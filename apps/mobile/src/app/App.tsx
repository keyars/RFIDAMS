import { useEffect } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import NetInfo from '@react-native-community/netinfo';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { fontAssets } from '../theme/fonts';
import { ThemeProvider } from '../theme/ThemeProvider';
import { RootNavigator } from '../navigation/RootNavigator';
import { deviceKeyAvailable } from '../../modules/device-key';
import { useShell } from '../state/shellStore';

export default function App() {
  const [fontsLoaded] = useFonts(fontAssets);

  // The only live source in P1: the real network state. Sync, release and user data arrive in later phases.
  useEffect(() => NetInfo.addEventListener((s) => useShell.getState().patch({ online: s.isConnected !== false })), []);

  if (!deviceKeyAvailable) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#F5F7FB' }}>
        <Text style={{ fontSize: 18, fontWeight: '700', color: '#0B1B3F', marginBottom: 8 }}>This build is out of date</Text>
        <Text style={{ fontSize: 15, color: '#4A5A78', textAlign: 'center' }}>The app is missing a native part that the new code needs. Rebuild it with npx expo run:ios or run:android.</Text>
      </View>
    );
  }
  if (!fontsLoaded) return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator /></View>;
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <RootNavigator />
        <StatusBar style="dark" />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
