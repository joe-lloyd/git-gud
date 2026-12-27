import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Alert, AppState, FlatList, Pressable, Text, View } from 'react-native'
import type { NativeStackScreenProps } from '@react-navigation/native-stack'
import type { PeerEvent } from '@gitgud/peer-protocol'
import { Badge, Button, Empty, Loading, Mono, Screen } from '../ui/atoms'
import { theme } from '../ui/theme'
import { useAppState } from '../state/AppState'
import { keepIfEqual } from '../state/keepIfEqual'
import type { LogRow } from '../net/lanes'
import { liveStream } from '../net/liveStream'
import type { RootStack } from '../navigation'
import { CommitGraph, type FileChange } from '../ui/Graph'
import { WorkingTree, type RepoStatus } from '../ui/WorkingTree'

type Tab = 'graph' | 'tree' | 'activity'

// One repository: commit graph (lanes), working tree, live activity. The SSE
// stream is open only while this screen is mounted and the app is in front.
export const RepoScreen: React.FC<NativeStackScreenProps<RootStack, 'Repo'>> = ({ navigation, route }) => {
  const { machines, client } = useAppState()
  const m = machines.find((x) => x.peerId === route.params.peerId)
  const { repoPath, name } = route.params
  const [tab, setTab] = useState<Tab>('graph')
  const [log, setLog] = useState<LogRow[] | null>(null)
  const [status, setStatus] = useState<RepoStatus | null>(null)
  const [activity, setActivity] = useState<Array<{ id: number; ts: number; text: string }>>([])
  const note = useCallback((text: string) => setActivity((a) => [{ id: (a[0]?.id ?? 0) + 1, ts: Date.now(), text }, ...a].slice(0, 100)), [])
  const [live, setLive] = useState<'connecting' | 'live' | 'offline'>('connecting')
  const [busyAction, setBusyAction] = useState<'fetch' | 'pull' | 'push' | null>(null)
  const scopes = m?.scopes ?? []

  // Tap-to-approve writes (M6/M7): only the methods the host granted this
  // phone, and only the safe variants — the host forces pull --ff-only and a
  // non-force push for companion devices, so nothing here can rewrite history.
  const LABEL = { fetch: 'Fetch', pull: 'Pull (fast-forward only)', push: 'Push' } as const
  const runScoped = (action: 'fetch' | 'pull' | 'push') => {
    if (!client || !m) return
    const what = action === 'fetch' ? 'git fetch --all --prune' : action === 'pull' ? 'git pull --ff-only' : `git push (${status?.branch ?? 'current branch'}, never forced)`
    Alert.alert(`${LABEL[action]} on ${m.name}?`, `Runs \`${what}\` in ${name} on ${m.name}.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: LABEL[action].split(' ')[0], onPress: async () => {
        setBusyAction(action)
        try {
          if (action === 'fetch') { await client.fetch(m, repoPath); note('fetch (from phone) ✓') }
          else if (action === 'pull') {
            const r = await client.pull(m, repoPath)
            note(r.success ? 'pull --ff-only (from phone) ✓' : `pull refused: ${r.kind ?? 'error'}`)
            if (!r.success) Alert.alert('Pull not possible', r.kind === 'diverged' || /not possible to fast-forward|non-fast-forward|diverg/i.test(r.error ?? '') ? 'The local branch has commits the remote does not — a fast-forward is not possible. Resolve that on the desktop.' : (r.error ?? 'unknown error'))
          } else {
            const r = await client.push(m, repoPath)
            note(r.success ? 'push (from phone) ✓' : `push failed: ${r.error ?? ''}`)
            if (!r.success) Alert.alert('Push failed', /rejected|non-fast-forward|fetch first/i.test(r.error ?? '') ? 'The remote has commits you do not have. Pull first (fast-forward) or sort it out on the desktop — the phone never force-pushes.' : (r.error ?? 'unknown error'))
          }
          load()
        } catch (e) { Alert.alert(`${LABEL[action]} failed`, String((e as Error).message)) } finally { setBusyAction(null) }
      } },
    ])
  }
  const load = useCallback(() => {
    if (!client || !m) return
    // A failed refresh keeps what is on screen instead of showing an empty repo.
    client.rpc<LogRow[]>(m, repoPath, 'getLog', [200]).then((l) => setLog((prev) => keepIfEqual(prev, l))).catch(() => setLog((prev) => prev ?? []))
    client.rpc<RepoStatus>(m, repoPath, 'getStatus').then((s) => setStatus((prev) => keepIfEqual(prev, s))).catch(() => {})
  }, [client, m, repoPath])

  useEffect(() => {
    navigation.setOptions({ title: name })
    load()
    if (!client || !m) return
    const onEvent = (ev: PeerEvent) => {
      if (ev.type === 'repo-changed') { note('repo changed'); load() }
      else if (ev.type === 'activity') {
        const rec = ev.record as { args?: string[]; failed?: boolean }
        note(`${rec.failed ? '✗ ' : ''}${rec.args?.slice(0, 3).join(' ') ?? 'activity'}`)
      }
    }
    let opened = false
    const stream = liveStream(
      (h) => client.events(m, [repoPath], onEvent, h.onClose, h.onOpen),
      {
        // Whatever changed while the stream was down sent no event.
        onOpen: () => { setLive('live'); if (opened) load(); opened = true },
        onClose: () => setLive('offline'),
      },
    )
    stream.start()
    const app = AppState.addEventListener('change', (s) => {
      if (s === 'active') stream.start()
      else if (s === 'background') { stream.stop(); setLive('connecting') }
    })
    return () => { app.remove(); stream.stop() }
  }, [client, m, repoPath, load, note, navigation, name])

  const details = useMemo(() => ({
    files: (sha: string) => client!.rpc<FileChange[]>(m!, repoPath, 'getCommitFiles', [sha]),
    message: (sha: string) => client!.rpc<string>(m!, repoPath, 'getCommitMessage', [sha]),
  }), [client, m, repoPath])
  const peerId = route.params.peerId
  const openCommitFile = useCallback((sha: string, path: string) => navigation.navigate('Diff', { peerId, repoPath, path, sha }), [navigation, peerId, repoPath])
  const openTreeFile = useCallback((path: string, staged: boolean) => navigation.navigate('Diff', { peerId, repoPath, path, staged }), [navigation, peerId, repoPath])

  if (!m) return <Screen><Empty>Machine not found.</Empty></Screen>
  const dirty = status ? status.staged.length + status.unstaged.length + status.untracked.length : 0

  return (
    <Screen>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingTop: 10 }}>
        {status && <Mono color={theme.accent}>{status.branch}</Mono>}
        {status && status.ahead > 0 && <Text style={{ color: theme.green, fontSize: 12 }}>↑{status.ahead}</Text>}
        {status && status.behind > 0 && <Text style={{ color: theme.cyan, fontSize: 12 }}>↓{status.behind}</Text>}
        <View style={{ flex: 1 }} />
        <Badge label={live === 'live' ? 'live' : live} color={live === 'live' ? theme.green : theme.textMuted} />
        {m.readOnly && <Badge label={scopes.length ? `read-only +${scopes.join(',')}` : 'read-only'} color={theme.cyan} />}
      </View>
      {scopes.length > 0 && (
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 12, paddingTop: 10 }}>
          {scopes.includes('fetch') && <View style={{ flex: 1 }}><Button label={busyAction === 'fetch' ? 'Fetching…' : 'Fetch'} disabled={busyAction !== null} onPress={() => runScoped('fetch')} /></View>}
          {scopes.includes('pull') && <View style={{ flex: 1 }}><Button label={busyAction === 'pull' ? 'Pulling…' : `Pull${status?.behind ? ` ↓${status.behind}` : ''}`} primary={!!status?.behind} disabled={busyAction !== null} onPress={() => runScoped('pull')} /></View>}
          {scopes.includes('push') && <View style={{ flex: 1 }}><Button label={busyAction === 'push' ? 'Pushing…' : `Push${status?.ahead ? ` ↑${status.ahead}` : ''}`} primary={!!status?.ahead} disabled={busyAction !== null} onPress={() => runScoped('push')} /></View>}
        </View>
      )}
      <View style={{ flexDirection: 'row', margin: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.border, overflow: 'hidden' }}>
        {(['graph', 'tree', 'activity'] as Tab[]).map((t) => (
          <Pressable key={t} onPress={() => setTab(t)} style={{ flex: 1, paddingVertical: 8, alignItems: 'center', backgroundColor: tab === t ? theme.bgHover : theme.bgElevated }}>
            <Text style={{ color: tab === t ? theme.text : theme.textMuted, fontSize: 13, fontWeight: '600' }}>{t === 'graph' ? 'Graph' : t === 'tree' ? `Working tree${dirty ? ` (${dirty})` : ''}` : 'Activity'}</Text>
          </Pressable>
        ))}
      </View>

      {tab === 'graph' && <CommitGraph log={log} load={details} onOpenFile={openCommitFile} />}

      {tab === 'tree' && (status === null ? <Loading /> : <WorkingTree status={status} machine={m.name} onOpenFile={openTreeFile} />)}

      {tab === 'activity' && (
        <FlatList data={activity} keyExtractor={(a) => String(a.id)} ListEmptyComponent={<Empty>Live events from {m.name} appear here while this screen is open: repo changes and git operations run there.</Empty>}
          renderItem={({ item }) => <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 12, paddingVertical: 6 }}><Mono>{new Date(item.ts).toLocaleTimeString()}</Mono><Text style={{ color: theme.text, fontSize: 13 }}>{item.text}</Text></View>} />
      )}
    </Screen>
  )
}

