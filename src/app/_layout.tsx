import { API_URL } from "@/constants/api";
import { setupCustomerNotificationTapHandler } from "@/services/notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import {
  DarkTheme,
  DefaultTheme,
  Stack,
  ThemeProvider,
  useRouter,
  useSegments,
} from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, useColorScheme, View } from "react-native";
SplashScreen.preventAutoHideAsync();
export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [isInitialReady, setIsInitialReady] = useState(false);
  useEffect(() => {
    const unsubscribe = setupCustomerNotificationTapHandler();
    return unsubscribe;
  }, []);
  return (
    <ThemeProvider value={colorScheme === "dark" ? DarkTheme : DefaultTheme}>
      <AuthCheck onReady={() => setIsInitialReady(true)} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: "#FFFFFF" },
          animation: "none",
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="salon/[id]" />
        <Stack.Screen name="account-suspended" />
      </Stack>
      {!isInitialReady && (
        <View style={styles.whiteGate} pointerEvents="none" />
      )}
    </ThemeProvider>
  );
}
const styles = StyleSheet.create({
  whiteGate: {
    ...StyleSheet.absoluteFill,
    backgroundColor: "#FFFFFF",
    zIndex: 9999,
  },
});
function AuthCheck({ onReady }: { onReady: () => void }) {
  const router = useRouter();
  const segments = useSegments();
  const didHideSplash = useRef(false);
  useEffect(() => {
    let isMounted = true;
    const finishStartup = () => {
      if (!didHideSplash.current) {
        didHideSplash.current = true;
        onReady();
        SplashScreen.hideAsync().catch(() => {});
      }
    };
    const checkRoute = async () => {
      try {
        const token = await AsyncStorage.getItem("authToken");
        const firstSegment = segments[0];
        const isAuthScreen = firstSegment === "auth";
        const isLocationScreen = firstSegment === "location";
        const isTabsScreen = firstSegment === "(tabs)";
        const isSuspendedScreen = firstSegment === "account-suspended";
        if (!token) {
          if (!isAuthScreen) {
            router.replace("/auth/login");
            // Wait until the login screen segment is active before revealing the app
            return;
          }
          finishStartup();
          return;
        }
        const customerId = await AsyncStorage.getItem("customerId");
        console.log("AUTH TOKEN:", token);
        console.log("CUSTOMER ID:", customerId);
        if (customerId) {
          try {
            const statusUrl = `${API_URL}/api/auth/status/${customerId}`;
            console.log("STATUS API:", statusUrl);
            const statusResponse = await fetch(statusUrl);
            const statusData = await statusResponse.json();
            console.log("STATUS RESPONSE:", statusResponse.status);
            console.log("STATUS DATA:", statusData);
            if (statusResponse.ok) {
              if (statusData.status === "SUSPENDED") {
                console.log("ACCOUNT IS SUSPENDED");
                if (!isSuspendedScreen && isMounted) {
                  router.replace("/account-suspended");
                  return;
                }
                finishStartup();
                return;
              }
              console.log("ACCOUNT STATUS:", statusData.status);
            }
          } catch (statusError) {
            console.log("ACCOUNT STATUS ERROR:", statusError);
          }
        }
        const locationSaved = await AsyncStorage.getItem("userLocationSaved");
        if (locationSaved !== "true") {
          if (!isLocationScreen && !isSuspendedScreen) {
            router.replace("/location");
            return;
          }
          finishStartup();
          return;
        }
        const lastResponse =
          await Notifications.getLastNotificationResponseAsync();
        if (lastResponse && isMounted) {
          const responseId = lastResponse.notification.request.identifier;
          const handledId = await AsyncStorage.getItem(
            "lastHandledNotificationId",
          );
          if (responseId !== handledId) {
            const data = lastResponse.notification.request.content.data;
            const type = String(data?.type || "").toUpperCase();
            const screen = String(data?.screen || "").toLowerCase();
            const isOffer =
              type === "NEW_OFFER" || screen === "offer" || screen === "offers";
            const isBooking =
              type.includes("BOOKING") ||
              screen === "bookings" ||
              screen === "booking";
            if (isOffer || isBooking) {
              await AsyncStorage.setItem(
                "lastHandledNotificationId",
                responseId,
              );
              await Notifications.clearLastNotificationResponseAsync();
              if (isOffer) {
                router.replace("/offers" as any);
              } else {
                const isCancelled =
                  type.includes("CANCEL") || screen === "rejected";
                router.replace(
                  isCancelled
                    ? ("/(tabs)/bookings?tab=rejected" as any)
                    : ("/(tabs)/bookings" as any),
                );
              }
              finishStartup();
              return;
            }
          }
        }
        if (isAuthScreen || isLocationScreen) {
          router.replace("/(tabs)");
          return;
        }
        if (isTabsScreen) {
          finishStartup();
          return;
        }
        finishStartup();
      } catch (error) {
        console.log("Route check error:", error);
        finishStartup();
      }
    };
    checkRoute();
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        checkRoute();
      }
    });
    return () => {
      isMounted = false;
      subscription.remove();
    };
  }, [segments]);
  return null;
}
