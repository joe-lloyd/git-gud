import React from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { Card, Hint, Mono, Title } from './atoms'
import { theme } from './theme'
import type { FileChange } from './Graph'

export type RepoStatus = { branch: string; ahead: number; behind: number; staged: FileChange[]; unstaged: FileChange[]; untracked: string[] }

/** Staged and changed files. Memoized: live activity must not re-render a tree of a thousand files. */
export const WorkingTree: React.FC<{ status: RepoStatus; machine: string; onOpenFile: (path: string, staged: boolean) => void }> = React.memo(({ status, machine, onOpenFile }) => (
  <ScrollView>
    {(['staged', 'unstaged'] as const).map((sec) => (
      <Card key={sec}>
        <Title>{sec === 'staged' ? `Staged (${status.staged.length})` : `Changes (${status.unstaged.length + status.untracked.length})`}</Title>
        {status[sec].map((f) => (
          <Pressable key={f.path} onPress={() => onOpenFile(f.path, sec === 'staged')} style={{ flexDirection: 'row', paddingVertical: 6, gap: 8 }}>
            <Mono color={theme.yellow}>{(f.status ?? 'M').slice(0, 1)}</Mono><Text style={{ color: theme.text, fontSize: 13, flex: 1 }} numberOfLines={1}>{f.path}</Text>
            {f.add ? <Text style={{ color: theme.green, fontSize: 12 }}>+{f.add}</Text> : null}{f.del ? <Text style={{ color: theme.red, fontSize: 12 }}>-{f.del}</Text> : null}
          </Pressable>
        ))}
        {sec === 'unstaged' && status.untracked.map((p) => <View key={p} style={{ flexDirection: 'row', paddingVertical: 6, gap: 8 }}><Mono color={theme.green}>?</Mono><Text style={{ color: theme.textSecondary, fontSize: 13 }}>{p}</Text></View>)}
        {sec === 'staged' && status.staged.length === 0 && <Hint>Nothing staged</Hint>}
        {sec === 'unstaged' && status.unstaged.length + status.untracked.length === 0 && <Hint>Working tree clean</Hint>}
      </Card>
    ))}
    <View style={{ padding: 12 }}><Hint>Viewing only — stage, discard and commit from a desktop Git Gud connected to {machine}.</Hint></View>
  </ScrollView>
))
