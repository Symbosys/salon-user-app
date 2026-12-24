import { API_URL } from "@/constants/api";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import { useRouter } from "expo-router";
import { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });

const formatErrorDetail = (error: unknown): string => {
  if (!error) return "Unknown error";
  if (error instanceof Error) {
    const code = (error as { code?: string }).code;
    return code ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
};

export default function LocationScreen() {
  const router = useRouter();
  const [loadingLocation, setLoadingLocation] = useState(false);
  const handleAllowLocation = async () => {
    if (loadingLocation) return;
    setLoadingLocation(true);
    let stage = "INIT";
    try {
      // Stage 1: Foreground permission
      stage = "PERMISSION";
      let status: Location.PermissionStatus;
      try {
        const perm = await Location.requestForegroundPermissionsAsync();
        status = perm.status;
      } catch (permError) {
        console.error("[Location][PERMISSION]", permError);
        Alert.alert(
          "Location Permission Error",
          `Unable to request location permission (${formatErrorDetail(permError)}). Please enable Location permission in app settings.`,
        );
        return;
      }
      if (status !== "granted") {
        Alert.alert(
          "Location Permission Required",
          "Please allow location access to find nearby salons.",
        );
        return;
      }

      // Stage 2: Device GPS toggle check
      stage = "SERVICES";
      try {
        const servicesEnabled = await Location.hasServicesEnabledAsync();
        if (!servicesEnabled) {
          Alert.alert(
            "Turn On Location",
            "Please turn on your phone's GPS / Location service and try again.",
          );
          return;
        }
      } catch (svcError) {
        console.warn("[Location][SERVICES]", svcError);
      }

      // Stage 3: Multi-tier GPS detection (each tier isolated so one failure never aborts all)
      stage = "GPS";
      let location: Location.LocationObject | null = null;
      let lastGpsError: unknown = null;

      try {
        location = await withTimeout(
          Location.getCurrentPositionAsync({
            accuracy: Location.Accuracy.Balanced,
          }),
          10000,
          "Balanced GPS",
        );
      } catch (err) {
        lastGpsError = err;
        console.warn("[Location][GPS Balanced failed]", err);
      }

      if (!location) {
        try {
          location = await withTimeout(
            Location.getCurrentPositionAsync({
              accuracy: Location.Accuracy.Low,
            }),
            8000,
            "Low GPS",
          );
        } catch (err) {
          lastGpsError = err;
          console.warn("[Location][GPS Low failed]", err);
        }
      }

      if (!location) {
        try {
          location = await Location.getLastKnownPositionAsync({
            maxAge: 15 * 60 * 1000,
            requiredAccuracy: 5000,
          });
        } catch (err) {
          lastGpsError = err;
          console.warn("[Location][GPS LastKnown failed]", err);
        }
      }

      if (!location) {
        Alert.alert(
          "Location Error",
          `Could not detect GPS signal (${formatErrorDetail(lastGpsError)}). Please turn on Location Accuracy / move near a window and try again.`,
        );
        return;
      }

      const { latitude, longitude } = location.coords;

      // Stage 4: Reverse geocode (backend Ola Maps with 10s timeout -> on-device fallback -> safe coords fallback)
      stage = "REVERSE_GEOCODE";
      let detectedLocation: {
        latitude: number;
        longitude: number;
        locality: string;
        city: string;
        state: string;
        pincode: string;
        address: string;
      } | null = null;

      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        try {
          const response = await fetch(
            `${API_URL}/api/location/reverse-geocode`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                latitude,
                longitude,
              }),
              signal: controller.signal,
            },
          );
          const rawText = await response.text();
          let data: any = null;
          try {
            data = rawText ? JSON.parse(rawText) : null;
          } catch {
            data = null;
          }
          const address = data?.result;
          if (response.ok && address) {
            const components = address.address_components || [];
            const getComponent = (type: string) => {
              const component = components.find((item: any) =>
                item.types?.includes(type),
              );
              return component?.long_name || "";
            };
            const city =
              getComponent("locality") ||
              getComponent("administrative_area_level_2") ||
              "";
            const state = getComponent("administrative_area_level_1");
            const pincode = getComponent("postal_code");
            const formatted = address.formatted_address || "";
            detectedLocation = {
              latitude,
              longitude,
              locality: formatted,
              city,
              state,
              pincode,
              address: formatted,
            };
          } else {
            console.warn(
              "[Location][Backend ReverseGeocode failed]",
              response.status,
              rawText,
            );
          }
        } finally {
          clearTimeout(timeoutId);
        }
      } catch (apiError) {
        console.warn("[Location][Backend ReverseGeocode error]", apiError);
      }

      if (!detectedLocation) {
        try {
          const deviceResults = await withTimeout(
            Location.reverseGeocodeAsync({ latitude, longitude }),
            8000,
            "On-device geocode",
          );
          const first = deviceResults?.[0];
          if (first) {
            const parts = [
              first.name,
              first.street,
              first.district || first.subregion,
              first.city,
              first.region,
              first.postalCode,
            ].filter(Boolean);
            const formatted = Array.from(new Set(parts)).join(", ");
            detectedLocation = {
              latitude,
              longitude,
              locality: formatted || first.city || first.district || "Current Location",
              city: first.city || first.subregion || "",
              state: first.region || "",
              pincode: first.postalCode || "",
              address: formatted || `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
            };
          }
        } catch (geoError) {
          console.warn("[Location][On-device geocode error]", geoError);
        }
      }

      if (!detectedLocation) {
        const coordText = `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        detectedLocation = {
          latitude,
          longitude,
          locality: "Current Location",
          city: "",
          state: "",
          pincode: "",
          address: coordText,
        };
      }

      // Stage 5: Persist and enter Home
      stage = "SAVE";
      await AsyncStorage.setItem(
        "userLocation",
        JSON.stringify(detectedLocation),
      );
      await AsyncStorage.setItem("userLocationSaved", "true");
      router.replace("/(tabs)" as any);
    } catch (error) {
      console.error(`[Location][${stage}]`, error);
      Alert.alert(
        "Location Error",
        `Failed at ${stage}: ${formatErrorDetail(error)}`,
      );
    } finally {
      setLoadingLocation(false);
    }
  };
  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.content}>
        <View style={styles.iconCircle}>
          <Text style={styles.locationIcon}>📍</Text>
        </View>
        <Text style={styles.title}>Allow Location Access</Text>
        <Text style={styles.subtitle}>
          We need your location to show nearby salons and available appointments
          in your area.
        </Text>
        <View style={styles.infoCard}>
          <View style={styles.infoIconCircle}>
            <Text style={styles.infoIcon}>📍</Text>
          </View>
          <View style={styles.infoContent}>
            <Text style={styles.infoTitle}>Find salons near you</Text>
            <Text style={styles.infoText}>
              Your location helps us show the salons closest to you.
            </Text>
          </View>
        </View>
        <TouchableOpacity
          style={[styles.allowButton, loadingLocation && styles.disabledButton]}
          activeOpacity={0.8}
          onPress={handleAllowLocation}
          disabled={loadingLocation}
        >
          {loadingLocation ? (
            <>
              <ActivityIndicator size="small" color="#FFFFFF" />
              <Text style={styles.loadingButtonText}>
                Detecting Location...
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.buttonIcon}>📍</Text>
              <Text style={styles.allowButtonText}>Allow Location</Text>
            </>
          )}
        </TouchableOpacity>
        <Text style={styles.bottomText}>
          Your location will be used to show nearby salons.
        </Text>
      </View>
    </SafeAreaView>
  );
}
const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#FFFFFF",
  },
  content: {
    flex: 1,
    paddingHorizontal: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  iconCircle: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: "#F0EBFF",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 26,
  },
  locationIcon: {
    fontSize: 50,
  },
  title: {
    fontSize: 27,
    fontWeight: "800",
    color: "#191522",
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 21,
    color: "#777",
    textAlign: "center",
    marginTop: 10,
    maxWidth: 340,
  },
  infoCard: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8F7FC",
    borderRadius: 18,
    padding: 16,
    marginTop: 28,
    borderWidth: 1,
    borderColor: "#EEEAF7",
  },
  infoIconCircle: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#EDE6FF",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 13,
  },
  infoIcon: {
    fontSize: 23,
  },
  infoContent: {
    flex: 1,
  },
  infoTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: "#191522",
  },
  infoText: {
    fontSize: 12,
    lineHeight: 18,
    color: "#777",
    marginTop: 4,
  },
  allowButton: {
    width: "100%",
    height: 56,
    backgroundColor: "#5B3CC4",
    borderRadius: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 28,
    elevation: 3,
    shadowColor: "#000",
    shadowOpacity: 0.12,
    shadowRadius: 5,
    shadowOffset: {
      width: 0,
      height: 3,
    },
  },
  disabledButton: {
    backgroundColor: "#CFC7E8",
  },
  buttonIcon: {
    fontSize: 18,
    marginRight: 8,
  },
  allowButtonText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
  },
  loadingButtonText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
    marginLeft: 9,
  },
  bottomText: {
    fontSize: 11,
    color: "#999",
    marginTop: 18,
    textAlign: "center",
  },
});
