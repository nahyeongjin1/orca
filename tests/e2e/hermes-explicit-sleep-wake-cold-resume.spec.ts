/**
 * Explicit workspace Sleep of finished Hermes panes, then Wake: each pane's own cold restore must
 * relaunch the REAL Hermes TUI with `--resume <its exact hook-reported session id>` and render that
 * same conversation — two sessions sharing one cwd must never collapse onto latest/continue.
 *
 * Opt-in (needs an installed Hermes Agent; everything runs in a disposable HERMES_HOME):
 *   ORCA_E2E_HERMES=1
 *   ORCA_E2E_HERMES_PYTHON=<hermes-agent>/venv/bin/python
 *   ORCA_E2E_HERMES_ENTRY=<hermes-agent>/hermes
 *   ORCA_E2E_HERMES_AGENT_ROOT=<hermes-agent>
 *
 * Run:
 *   SKIP_BUILD=1 ORCA_E2E_HERMES=1 ORCA_E2E_HERMES_PYTHON=… ORCA_E2E_HERMES_ENTRY=… \
 *   ORCA_E2E_HERMES_AGENT_ROOT=… pnpm exec playwright test \
 *     tests/e2e/hermes-explicit-sleep-wake-cold-resume.spec.ts \
 *     --config tests/playwright.config.ts --project electron-headless --workers=1
 *
 * What is real here: the Hermes TUI process, Orca's managed `orca-status` plugin posting the hook
 * session id over the loopback hook server, the store's explicit-sleep capture, PTY teardown, and the
 * pane's cold-restore `--resume` relaunch. What is a fixture: the two conversations are seeded
 * through Hermes' own session store (no model call), the model provider is a custom endpoint on a
 * closed loopback port (never contacted), and the FIRST launch of each pane is a manual `--resume`
 * of a seeded session (a fresh prompt would need a real model provider).
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Page } from '@stablyai/playwright-test'
import { test, expect } from './helpers/orca-app'
import {
  ensureTerminalVisible,
  getAllWorktreeIds,
  switchToWorktree,
  waitForActiveWorktree,
  waitForSessionReady
} from './helpers/store'
import {
  getTerminalContent,
  waitForActivePaneHookDescriptor,
  waitForActivePanePtyId,
  waitForActiveTerminalManager,
  waitForTerminalOutput
} from './helpers/terminal'
import {
  HERMES_PLUGIN_NAME,
  getPluginInitSource,
  getPluginManifest
} from '../../src/main/hermes/hermes-managed-plugin-source'
import { enablePlugin, serializeHermesConfig } from '../../src/main/hermes/hermes-config-yaml'
import { quoteStartupArg } from '../../src/shared/tui-agent-startup-shell'

const HERMES_E2E_ENABLED = process.env.ORCA_E2E_HERMES === '1'
const HERMES_PYTHON = process.env.ORCA_E2E_HERMES_PYTHON ?? ''
const HERMES_ENTRY = process.env.ORCA_E2E_HERMES_ENTRY ?? ''
const HERMES_AGENT_ROOT = process.env.ORCA_E2E_HERMES_AGENT_ROOT ?? ''
const SEED_SCRIPT = path.join(
  __dirname,
  'fixtures',
  'hermes-session-store',
  'seed-hermes-sessions.py'
)
// Why: a disposable Hermes home created inside the test (module scope would also run during the
// other project's collection and leak a directory); every Hermes PTY receives it through settings.
let hermesHome = ''
const RUN_TAG = Date.now().toString(36)
const SESSIONS = [
  { id: `20260906_170000_e2ea${RUN_TAG.slice(-2)}`, marker: `HERMES-E2E-A-${RUN_TAG}` },
  { id: `20260906_170001_e2eb${RUN_TAG.slice(-2)}`, marker: `HERMES-E2E-B-${RUN_TAG}` }
] as const

type PaneUnderTest = {
  tabId: string
  paneKey: string
  sessionId: string
  marker: string
}

function hermesCommand(): string {
  return `${quoteStartupArg(HERMES_PYTHON, 'posix')} ${quoteStartupArg(HERMES_ENTRY, 'posix')} --tui`
}

function seedHermesSessions(cwd: string): string {
  return execFileSync(
    HERMES_PYTHON,
    [SEED_SCRIPT, cwd, ...SESSIONS.flatMap((session) => [session.id, session.marker])],
    {
      env: {
        ...process.env,
        HERMES_HOME: hermesHome,
        ORCA_E2E_HERMES_AGENT_ROOT: HERMES_AGENT_ROOT
      },
      encoding: 'utf8'
    }
  )
}

/** The same files Orca's installer writes, produced by the same source functions. */
function installManagedPluginIntoFixtureHome(): void {
  const pluginDir = path.join(hermesHome, 'plugins', HERMES_PLUGIN_NAME)
  mkdirSync(pluginDir, { recursive: true })
  writeFileSync(path.join(pluginDir, 'plugin.yaml'), getPluginManifest())
  writeFileSync(path.join(pluginDir, '__init__.py'), getPluginInitSource())
  // Why: the TUI refuses to open a session without a configured provider, so point a custom
  // provider at a closed loopback port. No key, no message is ever sent, no request can leave.
  const config = enablePlugin({
    model: { default: 'fixture-model', provider: 'custom', base_url: 'http://127.0.0.1:9/v1' }
  })
  writeFileSync(path.join(hermesHome, 'config.yaml'), serializeHermesConfig(config))
}

/** Live processes whose argv names this exact session id (the Hermes CLI and its TUI child). */
function hermesProcessesForSession(sessionId: string): { pid: number; args: string }[] {
  const table = execFileSync('ps', ['-axo', 'pid=,args='], { encoding: 'utf8' })
  return table
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('--resume') && line.includes(sessionId))
    .map((line) => {
      const [pid, ...rest] = line.split(/\s+/)
      return { pid: Number(pid), args: rest.join(' ') }
    })
    .filter((entry) => entry.pid !== process.pid)
}

async function readWorktreePath(page: Page, worktreeId: string): Promise<string> {
  const worktreePath = await page.evaluate(
    (id) => window.__store?.getState().getKnownWorktreeById(id)?.path ?? null,
    worktreeId
  )
  if (!worktreePath) {
    throw new Error(`worktree ${worktreeId} has no path in the store`)
  }
  return worktreePath
}

async function launchFixtureResumeTab(
  page: Page,
  worktreeId: string,
  session: (typeof SESSIONS)[number]
): Promise<PaneUnderTest> {
  const command = hermesCommand()
  const tabId = await page.evaluate(
    ({ worktreeId, command, sessionId, hermesHome }) => {
      const store = window.__store
      if (!store) {
        throw new Error('window.__store is unavailable')
      }
      const state = store.getState()
      const tab = state.createTab(worktreeId, undefined, undefined, { launchAgent: 'hermes' })
      // Why: this first launch is the fixture — it loads a seeded conversation instead of asking a
      // model. The captured launchConfig is what a real prompt launch would record for this pane.
      state.queueTabStartupCommand(tab.id, {
        command: `${command} '--resume' '${sessionId}'`,
        env: { HERMES_HOME: hermesHome },
        launchConfig: {
          agentCommand: command,
          agentArgs: '',
          agentEnv: { HERMES_HOME: hermesHome }
        },
        launchAgent: 'hermes',
        telemetry: { agent_kind: 'hermes', launch_source: 'sidebar', request_kind: 'new' }
      })
      state.setActiveTab(tab.id)
      state.setActiveTabType('terminal')
      return tab.id
    },
    { worktreeId, command, sessionId: session.id, hermesHome }
  )
  await waitForActiveTerminalManager(page, 30_000)
  await waitForActivePanePtyId(page, 30_000)
  const descriptor = await waitForActivePaneHookDescriptor(page, 30_000)
  // The real Hermes TUI renders the seeded transcript of exactly this session.
  await waitForTerminalOutput(page, session.marker, 60_000, 20_000)
  await expect
    .poll(() => hermesProcessesForSession(session.id).length, {
      timeout: 10_000,
      message: `no live Hermes process carries --resume ${session.id}`
    })
    .toBeGreaterThan(0)
  // Why: resuming posts `on_session_reset` through the managed plugin — Orca reads it as a finished
  // turn carrying the exact session id, which is what an idle, awaiting-input Hermes pane looks like.
  await expect
    .poll(
      () =>
        page.evaluate((paneKey) => {
          const entry = window.__store?.getState().agentStatusByPaneKey[paneKey]
          return entry
            ? { state: entry.state, agent: entry.agentType, id: entry.providerSession?.id ?? null }
            : null
        }, descriptor.paneKey),
      {
        timeout: 30_000,
        message: 'the managed Hermes plugin did not report a finished turn with its session id'
      }
    )
    .toEqual({ state: 'done', agent: 'hermes', id: session.id })
  return { tabId, paneKey: descriptor.paneKey, sessionId: session.id, marker: session.marker }
}

async function readLivePtyCount(page: Page, worktreeId: string): Promise<number> {
  return page.evaluate((id) => {
    const state = window.__store?.getState()
    if (!state) {
      return -1
    }
    return (state.tabsByWorktree[id] ?? []).reduce(
      (count, tab) => count + (state.ptyIdsByTabId[tab.id]?.length ?? 0),
      0
    )
  }, worktreeId)
}

async function readHostLiveTerminalCount(page: Page, worktreeId: string): Promise<number> {
  return page.evaluate(async (id) => {
    const response = await window.api.runtime.call({
      method: 'terminal.list',
      params: { worktree: `id:${id}`, requireFreshPtyLiveness: true }
    })
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return (response.result as { totalCount: number }).totalCount
  }, worktreeId)
}

async function describePaneForFailure(page: Page, pane: PaneUnderTest): Promise<string> {
  const store = await page.evaluate(
    ({ tabId, paneKey }) => {
      const state = window.__store?.getState()
      return {
        pendingStartup: state?.pendingStartupByTabId[tabId]?.command ?? null,
        sleepingRecord: Boolean(state?.sleepingAgentSessionsByPaneKey[paneKey]),
        agentStatus: state?.agentStatusByPaneKey[paneKey] ?? null
      }
    },
    { tabId: pane.tabId, paneKey: pane.paneKey }
  )
  const content = await getTerminalContent(page, 1_500)
  return JSON.stringify({ store, terminalTail: content.slice(-600) }, null, 2)
}

async function waitForColdResumedPane(
  page: Page,
  pane: PaneUnderTest,
  sleptAt: number
): Promise<void> {
  await page.evaluate((tabId) => {
    const state = window.__store?.getState()
    state?.setActiveTab(tabId)
    state?.setActiveTabType('terminal')
  }, pane.tabId)
  await waitForActiveTerminalManager(page, 30_000)
  await waitForActivePanePtyId(page, 30_000)
  // Why: the restored scrollback already shows the old transcript, so the marker alone proves
  // nothing. The relaunch is proven by a live process carrying --resume <this id> — the resume
  // command is delivered to the fresh shell after the cold-restore payload settles.
  try {
    await expect
      .poll(() => hermesProcessesForSession(pane.sessionId).length, {
        timeout: 90_000,
        message: `cold resume did not relaunch --resume ${pane.sessionId}`
      })
      .toBeGreaterThan(0)
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${await describePaneForFailure(page, pane)}`, {
      cause: error
    })
  }
  // The relaunched TUI's managed plugin re-reports this exact session after the sleep.
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ paneKey, sleptAt }) => {
            const entry = window.__store?.getState().agentStatusByPaneKey[paneKey]
            return entry && entry.updatedAt > sleptAt
              ? { agent: entry.agentType, id: entry.providerSession?.id ?? null }
              : null
          },
          { paneKey: pane.paneKey, sleptAt }
        ),
      {
        timeout: 60_000,
        message: `the relaunched Hermes TUI did not re-report session ${pane.sessionId}`
      }
    )
    .toEqual({ agent: 'hermes', id: pane.sessionId })
  // THE CLAIM: the relaunched real TUI shows this pane's own seeded conversation again.
  await waitForTerminalOutput(page, pane.marker, 60_000, 20_000)
  const content = await getTerminalContent(page, 20_000)
  expect(content).toContain(pane.marker)
}

test('explicitly slept finished Hermes panes wake into their own exact sessions', async ({
  orcaPage,
  registerPostElectronShutdownCleanup
}) => {
  test.skip(!HERMES_E2E_ENABLED, 'set ORCA_E2E_HERMES=1 with an installed Hermes Agent to run')
  test.skip(process.platform === 'win32', 'POSIX quoting and ps are used for the real Hermes CLI')
  test.skip(
    !HERMES_PYTHON || !HERMES_ENTRY || !HERMES_AGENT_ROOT || !existsSync(HERMES_ENTRY),
    'ORCA_E2E_HERMES_PYTHON, ORCA_E2E_HERMES_ENTRY and ORCA_E2E_HERMES_AGENT_ROOT must point at Hermes'
  )
  test.setTimeout(420_000)
  hermesHome = mkdtempSync(path.join(os.tmpdir(), 'orca-e2e-hermes-home-'))
  // Why: Hermes' gateway writes logs while shutting down, so removing the home before the app and its
  // PTY children are gone lets the shutdown recreate it.
  registerPostElectronShutdownCleanup(async () => {
    rmSync(hermesHome, { recursive: true, force: true })
    hermesHome = ''
  })

  await waitForSessionReady(orcaPage)
  const worktreeId = await waitForActiveWorktree(orcaPage)
  const otherWorktreeId = (await getAllWorktreeIds(orcaPage)).find((id) => id !== worktreeId)
  test.skip(!otherWorktreeId, 'sleep/wake needs the seeded secondary worktree to switch away to')
  if (!otherWorktreeId) {
    return
  }
  const worktreePath = await readWorktreePath(orcaPage, worktreeId)

  // Two conversations that share one cwd, in Hermes' own store; Orca's managed plugin installed.
  const seeded = seedHermesSessions(worktreePath)
  expect(seeded.trim().split('\n')).toHaveLength(SESSIONS.length)
  installManagedPluginIntoFixtureHome()
  await orcaPage.evaluate(
    async ({ command, hermesHome }) => {
      const state = window.__store!.getState()
      await state.updateSettings({
        agentCmdOverrides: { ...state.settings?.agentCmdOverrides, hermes: command },
        agentDefaultEnv: { ...state.settings?.agentDefaultEnv, hermes: { HERMES_HOME: hermesHome } }
      })
    },
    { command: hermesCommand(), hermesHome }
  )

  await ensureTerminalVisible(orcaPage)
  const panes: PaneUnderTest[] = []
  for (const session of SESSIONS) {
    panes.push(await launchFixtureResumeTab(orcaPage, worktreeId, session))
  }
  const [paneA, paneB] = panes
  expect(paneA.paneKey).not.toBe(paneB.paneKey)

  // Explicit workspace Sleep: switch away, shut the worktree's terminals down keeping identifiers.
  const sleptAt = Date.now()
  await switchToWorktree(orcaPage, otherWorktreeId)
  await orcaPage.evaluate(async (id) => {
    const state = window.__store!.getState()
    await state.shutdownWorktreeBrowsers(id)
    await state.shutdownWorktreeTerminals(id, { keepIdentifiers: true })
  }, worktreeId)
  await expect
    .poll(() => readLivePtyCount(orcaPage, worktreeId), {
      timeout: 15_000,
      message: 'sleep did not release the worktree PTYs'
    })
    .toBe(0)
  await expect
    .poll(() => readHostLiveTerminalCount(orcaPage, worktreeId), {
      timeout: 15_000,
      message: 'the host still reports live terminals for the slept worktree'
    })
    .toBe(0)
  for (const pane of panes) {
    expect(hermesProcessesForSession(pane.sessionId)).toEqual([])
  }

  // The finished panes became passive tab-open-only records with their own exact ids.
  const records = await orcaPage.evaluate(
    (paneKeys) =>
      paneKeys.map((paneKey) => {
        const record = window.__store?.getState().sleepingAgentSessionsByPaneKey[paneKey]
        return record
          ? {
              agent: record.agent,
              origin: record.origin,
              state: record.state,
              restoreOnTabOpenOnly: record.restoreOnTabOpenOnly ?? false,
              id: record.providerSession.id,
              agentCommand: record.launchConfig?.agentCommand ?? null,
              hermesHome: record.launchConfig?.agentEnv.HERMES_HOME ?? null
            }
          : null
      }),
    panes.map((pane) => pane.paneKey)
  )
  expect(records).toEqual(
    panes.map((pane) => ({
      agent: 'hermes',
      origin: 'worktree-sleep',
      state: 'done',
      restoreOnTabOpenOnly: true,
      id: pane.sessionId,
      agentCommand: hermesCommand(),
      hermesHome
    }))
  )

  // Wake: opening each tab cold-restores its own session in the real TUI.
  await switchToWorktree(orcaPage, worktreeId)
  await ensureTerminalVisible(orcaPage)
  await waitForColdResumedPane(orcaPage, paneB, sleptAt)
  await waitForColdResumedPane(orcaPage, paneA, sleptAt)
  for (const pane of panes) {
    expect(hermesProcessesForSession(pane.sessionId).length).toBeGreaterThan(0)
  }
  // Why: the slept record is consumed by the cold restore; what remains is the relaunched TUI's own
  // provisional `live` checkpoint for the same exact id, never the passive worktree-sleep record.
  await expect
    .poll(
      () =>
        orcaPage.evaluate(
          (paneKeys) =>
            paneKeys.map((paneKey) => {
              const record = window.__store?.getState().sleepingAgentSessionsByPaneKey[paneKey]
              return record
                ? {
                    origin: record.origin ?? null,
                    restoreOnTabOpenOnly: record.restoreOnTabOpenOnly ?? false,
                    id: record.providerSession.id
                  }
                : null
            }),
          panes.map((pane) => pane.paneKey)
        ),
      { timeout: 15_000, message: 'cold restore did not replace the slept records' }
    )
    .toEqual(
      panes.map((pane) => ({ origin: 'live', restoreOnTabOpenOnly: false, id: pane.sessionId }))
    )
})
