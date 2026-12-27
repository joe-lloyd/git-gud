import { useState, useCallback, useEffect, useRef } from 'react'
import type { CommitNode, BranchData, StashInfo, RepoStatus, WorktreeInfo, RemoteInfo, TagInfo, SavedTab, OtherRefNamespace } from '../../preload/index'
import { useToasts } from '../components/Toast/Toast'
import { isPeerPath } from '../lib/peerPath'
import { keepIfEqual } from '../lib/keepIfEqual'

const EMPTY_BRANCHES: BranchData = { local: [], remote: [] }

export interface GraphLogOptions {
  /** Walk tool-private ref namespaces (refs/t3/*, refs/notes, …) too. */
  includeOtherRefs: boolean
  /** Gerrit mode: walk every mirrored patchset, not just each change's latest. */
  includeGerritPatchsets?: boolean
}

const DEFAULT_LOG_OPTIONS: GraphLogOptions = { includeOtherRefs: false, includeGerritPatchsets: false }

export function useGitRepo(logOptions: GraphLogOptions = DEFAULT_LOG_OPTIONS) {
  // One tab per repository. `repoPath` is the ACTIVE WORKTREE path (what all
  // git reads/writes target); `mainPath` is the repo's main worktree — the
  // tab's identity. Switching worktrees changes repoPath, never the tab.
  const [repoPath, setRepoPath]       = useState<string | null>(null)
  const [mainPath, setMainPath]       = useState<string | null>(null)
  const [openTabs, setOpenTabs]       = useState<SavedTab[]>([])
  const [commits, setCommits]         = useState<CommitNode[]>([])
  const [branches, setBranches]       = useState<BranchData>(EMPTY_BRANCHES)
  const [stashes, setStashes]         = useState<StashInfo[]>([])
  const [tags, setTags]               = useState<TagInfo[]>([])
  const [worktrees, setWorktrees]     = useState<WorktreeInfo[]>([])
  const [status, setStatus]           = useState<RepoStatus | null>(null)
  const [remotes, setRemotes]         = useState<RemoteInfo[]>([])
  // Tool-private ref namespaces present in the repo (refs/t3, refs/notes, …).
  // Only used to label the "Other refs" toggle; empty in normal repos.
  const [otherRefNamespaces, setOtherRefNamespaces] = useState<OtherRefNamespace[]>([])
  const [loading, setLoading]         = useState(false)
  const [error, setError]             = useState<string | null>(null)
  const [selectedSha, setSelectedSha] = useState<string | null>(null)
  // True while any silent refresh is in flight (manual, focus, FS-watcher,
  // post-mutation). Drives the toolbar refresh indicator — unlike `loading`
  // it never swaps the UI out, it just animates. Counter-backed so
  // overlapping refreshes don't flicker the flag off early.
  const [refreshing, setRefreshing]   = useState(false)
  const refreshCount = useRef(0)
  const logOptionsRef = useRef(logOptions)
  // The path fetchAll is currently reading — set before the fetch (repoPath
  // state lags behind) so failures can name the right repo / peer.
  const fetchPathRef = useRef<string | null>(null)
  // Worktree path currently being abandoned because its folder vanished.
  const recoveringRef = useRef<string | null>(null)

  const toast = useToasts()

  // Clear all repo-scoped state; used when last tab closes or Go Home is pressed.
  const clearRepoState = useCallback(() => {
    setCommits([])
    setBranches(EMPTY_BRANCHES)
    setStashes([])
    setTags([])
    setWorktrees([])
    setStatus(null)
    setRemotes([])
    setSelectedSha(null)
    setError(null)
  }, [])

  const handleGoHome = useCallback(() => {
    // Keep the tabs (services + persisted list) intact — user just wants to
    // visit the welcome screen. Closing tabs would lose the session. We
    // deactivate in main by closing only the ACTIVE service's watcher, via
    // the close-tab IPC on a no-op… actually we leave services alone too;
    // worst case the watcher keeps polling a repo while the user is on home,
    // which is cheap.
    // Clearing the read path also stands down any in-flight fetch or
    // deleted-worktree recovery, so they can't pull the user back in.
    fetchPathRef.current = null
    setRepoPath(null)
    setMainPath(null)
    setSelectedSha(null)
    setError(null)
  }, [])

  // Persist the tab list + active tab (fire-and-forget).
  const persistTabs = useCallback((tabs: SavedTab[], active: string | null) => {
    window.gitApi.saveTabs({ tabs, active }).catch(() => {})
  }, [])

  // The repo's main worktree path — the tab's identity. Falls back to the
  // opened path when the worktree listing fails (bare/odd setups).
  const resolveMainPath = useCallback(async (openedPath: string): Promise<string> => {
    try {
      const worktrees = await window.gitApi.getWorktrees()
      return worktrees.find((w) => w.isMain)?.path ?? openedPath
    } catch { return openedPath }
  }, [])

  // Fetch every piece of repo state. Used by both initial load and refresh.
  // Doesn't touch loading state — caller decides whether to show a spinner.
  const fetchAll = useCallback(async () => {
    // The path these reads are for. If the tab moves to another path while
    // they're in flight (tab/worktree switch, deleted-worktree recovery), the
    // results are stale — possibly empty reads of a vanished folder — and
    // must not overwrite the new path's state.
    const startPath = fetchPathRef.current
    const [log, branchData, stashData, tagData, st, wt, rmts, otherRefs] = await Promise.all([
      window.gitApi.getLog(2000, {
        includeOtherRefs: logOptionsRef.current.includeOtherRefs,
        includeGerritPatchsets: logOptionsRef.current.includeGerritPatchsets ?? false,
      }),
      window.gitApi.getBranches(),
      window.gitApi.getStashes(),
      window.gitApi.getTags(),
      window.gitApi.getStatus(),
      window.gitApi.getWorktrees(),
      window.gitApi.getRemotes(),
      // Optional call: an older preload (dev reload against a stale main)
      // simply reports no extra namespaces instead of failing the whole load.
      Promise.resolve(window.gitApi.getOtherRefNamespaces?.() ?? []).catch(() => [] as OtherRefNamespace[]),
    ])
    if (fetchPathRef.current !== startPath) return
    // Keep the same array reference when the log is truly unchanged — a fresh
    // array every refresh would needlessly re-run the (worker-based) graph
    // layout. But the comparison must include refs and parents, not just SHAs:
    // a `reset`/branch move can leave the SHA list identical (orphaned commits
    // stay reachable via origin/*) while HEAD/branch pills move to another node.
    // Comparing SHAs alone froze those pills at the old tip after a hard reset.
    setCommits((prev) =>
      prev.length === log.length &&
      prev.every((c, i) =>
        c.sha === log[i].sha &&
        c.refs.join('\x1f') === log[i].refs.join('\x1f') &&
        c.parents.join(' ') === log[i].parents.join(' '),
      )
        ? prev
        : log,
    )
    // For a peer repo a null status means the peer didn't answer — surface
    // that instead of quietly rendering an empty graph. Local repos keep the
    // pre-existing behaviour (null status is tolerated).
    const p = fetchPathRef.current
    if (st === null && p && isPeerPath(p)) {
      const ps = await window.peerApi?.statusFor(p).catch(() => null)
      const who = ps?.name ?? 'The peer'
      throw new Error(ps?.status === 'revoked'
        ? `${who} revoked this machine's access. Pair with it again to reopen the repository.`
        : `${who} is unreachable — this repository lives on that machine. Retry when it's back online.`)
    }
    setBranches((prev) => keepIfEqual(prev, branchData))
    setStashes((prev) => keepIfEqual(prev, stashData))
    setTags((prev) => keepIfEqual(prev, tagData))
    setWorktrees((prev) => keepIfEqual(prev, wt))
    setStatus((prev) => keepIfEqual(prev, st))
    setRemotes((prev) => keepIfEqual(prev, rmts))
    setOtherRefNamespaces((prev) => keepIfEqual(prev, otherRefs))
  }, [])

  // Open a repo (or one of its worktrees). Opening any worktree of an
  // already-open repository merges into that repo's single tab. Main is
  // idempotent: openPath re-activates if already loaded, otherwise creates
  // the GitService.
  const loadRepo = useCallback(async (path: string) => {
    setLoading(true); setError(null); setSelectedSha(null)
    try {
      const ok = await window.gitApi.openPath(path)
      if (!ok) {
        throw new Error(isPeerPath(path)
          ? 'Could not reach the peer that hosts this repository.'
          : 'Not a valid Git repository or path does not exist.')
      }
      fetchPathRef.current = path
      const [main] = await Promise.all([resolveMainPath(path), fetchAll()])
      window.gitApi.addRecentProject(main)
      setRepoPath(path)
      setMainPath(main)
      setOpenTabs((prev) => {
        const exists = prev.some((t) => t.main === main)
        const next = exists
          ? prev.map((t) => (t.main === main ? { ...t, worktree: path } : t))
          : [...prev, { main, worktree: path }]
        persistTabs(next, main)
        return next
      })
    } catch (e) { setError(String(e)) }
    finally { setLoading(false) }
  }, [fetchAll, resolveMainPath, persistTabs])

  // Switch to an already-open tab — lands on whichever worktree was active
  // in it. A worktree deleted since then falls back to the main worktree.
  const switchTab = useCallback(async (main: string) => {
    if (main === mainPath) return
    const tab = openTabs.find((t) => t.main === main)
    if (!tab) return
    setLoading(true); setError(null); setSelectedSha(null)
    try {
      let target = tab.worktree
      let ok = await window.gitApi.openPath(target)
      if (!ok && target !== tab.main) {
        target = tab.main
        ok = await window.gitApi.openPath(target)
      }
      if (!ok) throw new Error(`Tab "${main}" is not loadable.`)
      fetchPathRef.current = target
      await fetchAll()
      setRepoPath(target)
      setMainPath(main)
      setOpenTabs((prev) => {
        const next = prev.map((t) => (t.main === main ? { ...t, worktree: target } : t))
        persistTabs(next, main)
        return next
      })
    } catch (e) { setError(String(e)) }
    finally { setLoading(false) }
  }, [mainPath, openTabs, fetchAll, persistTabs])

  // Switch the active worktree WITHIN the current tab — worktrees are a
  // feature of the repo, not separate projects.
  const switchWorktree = useCallback(async (path: string) => {
    if (!mainPath || path === repoPath) return
    const ok = await window.gitApi.openPath(path)
    if (!ok) { toast.error('Worktree unavailable', path); return }
    setSelectedSha(null)
    setRepoPath(path)
    fetchPathRef.current = path
    setOpenTabs((prev) => {
      const next = prev.map((t) => (t.main === mainPath ? { ...t, worktree: path } : t))
      persistTabs(next, mainPath)
      return next
    })
    await fetchAll().catch(() => {})
  }, [mainPath, repoPath, fetchAll, persistTabs, toast])

  // Close a tab. If it was active, fall back to another open tab (or Welcome).
  const closeTab = useCallback(async (main: string) => {
    const tab = openTabs.find((t) => t.main === main)
    await window.gitApi.closeTab(main, tab && tab.worktree !== main ? [tab.worktree] : [])
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.main !== main)
      if (main === mainPath) {
        const fallback = next[next.length - 1] ?? null
        if (fallback) {
          // Fire-and-forget — async swap, UI will catch up on next render
          window.gitApi.openPath(fallback.worktree).then((ok) => {
            const target = ok ? fallback.worktree : fallback.main
            if (!ok) window.gitApi.openPath(fallback.main).catch(() => {})
            setRepoPath(target)
            setMainPath(fallback.main)
            fetchPathRef.current = target
            fetchAll().catch(() => {})
          })
          persistTabs(next, fallback.main)
        } else {
          setRepoPath(null)
          setMainPath(null)
          clearRepoState()
          persistTabs(next, null)
        }
      } else {
        persistTabs(next, mainPath)
      }
      return next
    })
  }, [openTabs, mainPath, fetchAll, clearRepoState, persistTabs])

  // Reorder tabs (drag & drop in the tab bar). Pure list move — the active
  // tab and its services are untouched; only the persisted order changes.
  const reorderTabs = useCallback((from: number, to: number) => {
    setOpenTabs((prev) => {
      if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) return prev
      const next = [...prev]
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      persistTabs(next, mainPath)
      return next
    })
  }, [persistTabs, mainPath])

  // Silent refresh — no spinner, no openPath. Just re-reads state using the
  // existing gitService in main. Used by focus, FS-watcher, and post-mutation
  // refresh. Failure leaves the UI on its previous data (no flashes).
  const refresh = useCallback(async () => {
    if (!repoPath) return
    refreshCount.current += 1
    setRefreshing(true)
    try {
      // The active linked worktree was deleted from under the tab (terminal
      // `git worktree remove`, another tool, rm -rf). Every git call against
      // it fails, which used to leave the tab blank with no way back — land
      // on the main worktree instead. Focus / FS-watcher refreshes reach here.
      if (mainPath && repoPath !== mainPath && !isPeerPath(repoPath) &&
          await window.gitApi.isPathGone?.(repoPath).catch(() => false)) {
        // A tab/worktree switch (or Go Home) landed while we checked — the
        // vanished worktree is no longer what's on screen; leave it be.
        if (fetchPathRef.current !== repoPath) return
        // Focus + watcher refreshes can race; recover (and toast) once.
        if (recoveringRef.current === repoPath) return
        recoveringRef.current = repoPath
        try {
          const ok = await window.gitApi.openPath(mainPath)
          if (fetchPathRef.current !== repoPath) {
            // Switched away while main was opening: our openPath may have made
            // this tab's main the active service behind the user's back, so
            // hand activation back to wherever they went.
            const now = fetchPathRef.current
            if (ok && now) await window.gitApi.openPath(now).catch(() => false)
            return
          }
          if (!ok) {
            setError(`The worktree "${repoPath}" was removed and the main worktree "${mainPath}" can't be opened.`)
            return
          }
          setSelectedSha(null)
          setRepoPath(mainPath)
          fetchPathRef.current = mainPath
          setOpenTabs((prev) => {
            const next = prev.map((t) => (t.main === mainPath ? { ...t, worktree: mainPath } : t))
            persistTabs(next, mainPath)
            return next
          })
          toast.warning('Worktree removed',
            `${repoPath.split('/').pop() ?? repoPath} no longer exists — switched to the main worktree.`)
        } finally { recoveringRef.current = null }
      }
      await fetchAll()
    } catch { /* keep prior state on transient failure */ }
    finally {
      refreshCount.current -= 1
      if (refreshCount.current === 0) setRefreshing(false)
    }
  }, [repoPath, mainPath, fetchAll, persistTabs, toast])

  // Always call the *latest* refresh from listeners — avoids stale closures
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh }, [refresh])

  // Log options are read through a ref so flipping them doesn't rebuild
  // fetchAll (and with it loadRepo / switchTab / every listener). The effect
  // below re-walks the log once the ref is current.
  const didLogOptionsMount = useRef(false)
  useEffect(() => {
    logOptionsRef.current = logOptions
    if (!didLogOptionsMount.current) { didLogOptionsMount.current = true; return }
    refreshRef.current()
  }, [logOptions.includeOtherRefs, logOptions.includeGerritPatchsets])

  // Refresh on window focus (catches external CLI ops while app was blurred)
  useEffect(() => {
    const onFocus = () => refreshRef.current()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  // Refresh on FS-watcher notification from main (debounced 200 ms)
  useEffect(() => {
    if (!repoPath) return
    return window.gitApi.onRepoChanged(() => refreshRef.current())
  }, [repoPath])

  // Restore the previous session's tabs on first mount. Each path is loaded
  // headlessly via addTab; only the last-active one is activated so the user
  // lands exactly where they left off. Stale paths (repo deleted/moved) are
  // silently dropped from the restored list.
  const didRestoreRef = useRef(false)
  useEffect(() => {
    if (didRestoreRef.current) return
    didRestoreRef.current = true
    ;(async () => {
      const saved = await window.gitApi.getSavedTabs().catch(() => null)
      if (!saved || saved.tabs.length === 0) return
      setLoading(true)
      try {
        // Load each tab headlessly, preferring its saved worktree and falling
        // back to the main worktree when the worktree folder is gone.
        const loaded: SavedTab[] = []
        const fellBack = new Set<string>()
        for (const tab of saved.tabs) {
          if (await window.gitApi.addTab(tab.worktree).catch(() => false)) {
            loaded.push(tab)
          } else if (tab.worktree !== tab.main && await window.gitApi.addTab(tab.main).catch(() => false)) {
            loaded.push({ main: tab.main, worktree: tab.main })
            // Only rewrite the saved worktree when its folder is really gone;
            // a one-off failed repo check should be retried next launch.
            if (await window.gitApi.isPathGone?.(tab.worktree).catch(() => false)) fellBack.add(tab.main)
          }
        }
        if (loaded.length === 0) return
        setOpenTabs(loaded)
        const target = loaded.find((t) => t.main === saved.active) ?? loaded[loaded.length - 1]
        // Write the worktree fallback back to disk, or every launch retries
        // the deleted folder. Tabs that didn't load at all stay saved as-is
        // (an unmounted drive may come back).
        if (fellBack.size > 0) {
          persistTabs(
            saved.tabs.map((t) => (fellBack.has(t.main) ? { main: t.main, worktree: t.main } : t)),
            target.main,
          )
        }
        const ok = await window.gitApi.activatePath(target.worktree).catch(() => false)
        if (!ok) return
        setRepoPath(target.worktree)
        setMainPath(target.main)
        fetchPathRef.current = target.worktree
        // Surface an unreachable peer as the tab's error state (with Retry)
        // instead of a silently empty graph; local failures stay quiet as before.
        await fetchAll().catch((e) => { if (isPeerPath(target.worktree)) setError(String(e)) })
      } finally {
        setLoading(false)
      }
    })()
  }, [fetchAll, persistTabs])

  const handleOpenRepo = useCallback(async () => {
    const path = await window.gitApi.openDialog()
    if (path) await loadRepo(path)
  }, [loadRepo])

  const handleCheckout = useCallback(async (branch: string) => {
    const result = await window.gitApi.checkout(branch)
    if (result.success) await refresh()
    else if (result.error) toast.error('Checkout failed', result.error)
  }, [refresh, toast])

  const handleFetch  = useCallback(async () => {
    const r = await window.gitApi.fetch()
    if (r.success) refresh()
    else toast.warning('Fetch failed', r.error)
  }, [refresh, toast])

  const handlePush   = useCallback(async (force = false) => {
    const r = await window.gitApi.push(force)
    if (r.success) {
      if (force) toast.success('Force pushed', 'Remote branch now matches your local branch.')
      refresh()
    } else if (force && /stale info|remote ref.+has changed/i.test(r.error ?? '')) {
      // --force-with-lease refused: the remote moved past our last fetch.
      toast.warning('Force push refused', 'The remote has new commits you haven\'t fetched. Fetch first, review, then retry.')
    } else {
      toast.error(force ? 'Force push failed' : 'Push failed', r.error)
    }
  }, [refresh, toast])

  return {
    repoPath, setRepoPath,
    mainPath,
    openTabs,
    commits, setCommits,
    branches, setBranches,
    stashes, setStashes,
    tags, setTags,
    worktrees, setWorktrees,
    status, setStatus,
    remotes, setRemotes,
    otherRefNamespaces,
    loading, setLoading,
    refreshing,
    error, setError,
    selectedSha, setSelectedSha,
    toast,
    methods: {
      handleGoHome,
      loadRepo,
      switchTab,
      switchWorktree,
      closeTab,
      reorderTabs,
      refresh,
      handleOpenRepo,
      handleCheckout,
      handleFetch,
      handlePush
    }
  }
}
