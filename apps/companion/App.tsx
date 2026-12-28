import React, { useEffect } from 'react'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { DarkTheme, NavigationContainer } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import * as Notifications from 'expo-notifications'
import { AppStateProvider, useAppState } from './src/state/AppState'
import { theme } from './src/ui/theme'
import type { RootStack } from './src/navigation'
import { MachinesScreen } from './src/screens/MachinesScreen'
import { PairScreen } from './src/screens/PairScreen'
import { ReposScreen } from './src/screens/ReposScreen'
import { RepoScreen } from './src/screens/RepoScreen'
import { CommitScreen } from './src/screens/CommitScreen'
import { DiffScreen } from './src/screens/DiffScreen'
import { PullsScreen } from './src/screens/PullsScreen'
import { PullScreen } from './src/screens/PullScreen'
import { PullFilesScreen } from './src/screens/PullFilesScreen'
import { handleNotificationResponse, registerPush, setupNotificationActions } from './src/push'
import { createNavigationContainerRef } from '@react-navigation/native'

const navRef = createNavigationContainerRef<RootStack>()

const Stack = createNativeStackNavigator<RootStack>()
// Screens are typed with NativeStackScreenProps; the navigator's
// ScreenComponentType generic fights the hoisted @types/react duplicates, so
// register through one explicit cast.
const screen = (c: unknown) => c as React.ComponentType<Record<string, unknown>>

Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }) })

const navTheme = { ...DarkTheme, colors: { ...DarkTheme.colors, background: theme.bg, card: theme.bgElevated, text: theme.text, primary: theme.accent, border: theme.border } }

const Root: React.FC = () => {
  const { client, machines } = useAppState()
  // eslint-disable-next-line react-hooks/exhaustive-deps -- register again when a machine is added or removed, not on every status change
  useEffect(() => { if (client && machines.length) registerPush(client, machines).catch(() => {}) }, [client, machines.length])
  useEffect(() => {
    setupNotificationActions()
    if (!client) return
    const sub = Notifications.addNotificationResponseReceivedListener((resp) =>
      handleNotificationResponse(client, machines, resp, (m, repoName) => {
        client.listRepos(m).then((repos) => { const r = repos.find((x) => x.name === repoName); if (r && navRef.isReady()) navRef.navigate('Repo', { peerId: m.peerId, repoPath: r.path, name: r.name }) }).catch(() => {})
      }))
    return () => sub.remove()
  }, [client, machines])
  return (
    <NavigationContainer ref={navRef} theme={navTheme} linking={{ prefixes: ['gitgud-peer://'], config: { screens: { Pair: 'pair' } } }}>
      <Stack.Navigator screenOptions={{ headerStyle: { backgroundColor: theme.bgElevated }, headerTintColor: theme.text, headerTitleStyle: { fontWeight: '600' }, contentStyle: { backgroundColor: theme.bg } }}>
        <Stack.Screen name="Machines" component={screen(MachinesScreen)} options={{ title: 'Git Gud' }} />
        <Stack.Screen name="Pair" component={screen(PairScreen)} options={{ title: 'Pair a machine' }} />
        <Stack.Screen name="Repos" component={screen(ReposScreen)} />
        <Stack.Screen name="Repo" component={screen(RepoScreen)} />
        <Stack.Screen name="Commit" component={screen(CommitScreen)} />
        <Stack.Screen name="Diff" component={screen(DiffScreen)} />
        <Stack.Screen name="Pulls" component={screen(PullsScreen)} />
        <Stack.Screen name="Pull" component={screen(PullScreen)} />
        <Stack.Screen name="PullFiles" component={screen(PullFilesScreen)} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}

export default function App() {
  return (
    <SafeAreaProvider>
      <AppStateProvider>
        <StatusBar style="light" />
        <Root />
      </AppStateProvider>
    </SafeAreaProvider>
  )
}
