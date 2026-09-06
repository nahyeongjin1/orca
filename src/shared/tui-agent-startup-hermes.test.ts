import { describe, expect, it } from 'vitest'
import { buildAgentResumeStartupPlan, buildAgentStartupPlan } from './tui-agent-startup'
import {
  unwrapPosixShellScript,
  unwrapPowerShellScript
} from './tui-agent-startup-script.test-fixture'

// Hermes is the only agent whose launch Orca rewrites token by token — it owns the startup query,
// the TUI mode, and where an override's flags may sit relative to the chat subcommand. Its cases
// outgrew the general startup-plan file.

describe('hermes startup plans', () => {
  it('moves Hermes command override flags after the chat subcommand', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run privately',
      cmdOverrides: { hermes: 'hermes --tui --provider anthropic' },
      agentArgs: '--yolo',
      platform: 'linux'
    })

    const script = unwrapPosixShellScript(plan?.launchCommand)
    expect(script).toContain("'--provider' 'anthropic' '--yolo' '--tui'")
    expect(plan?.env?.ORCA_HERMES_STARTUP_QUERY).toBe('run privately')
  })

  it.each([
    {
      shell: 'powershell' as const,
      override: '"C:\\Program Files\\Hermes\\hermes.exe" --tui',
      expected: "& 'C:\\Program Files\\Hermes\\hermes.exe' 'chat'"
    },
    {
      shell: 'cmd' as const,
      override: 'C:\\Tools\\hermes.exe --tui',
      expected: "& 'C:\\Tools\\hermes.exe' 'chat'"
    }
  ])('preserves Windows paths in Hermes command overrides on $shell', (testCase) => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: testCase.override },
      platform: 'win32',
      shell: testCase.shell
    })

    expect(unwrapPowerShellScript(plan?.launchCommand)).toContain(testCase.expected)
  })

  it('removes a configured duplicate chat subcommand', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: 'hermes --provider copilot chat --tui' },
      agentArgs: '--provider copilot chat --yolo',
      platform: 'linux'
    })

    const script = unwrapPosixShellScript(plan?.launchCommand)
    expect(script.match(/'chat'/g)).toHaveLength(1)
    expect(script).toContain("'--provider' 'copilot' '--yolo'")
  })

  it('preserves an option value named chat', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: 'hermes --profile chat --tui' },
      platform: 'linux'
    })

    expect(unwrapPosixShellScript(plan?.launchCommand)).toContain("'--profile' 'chat'")
  })

  it('keeps Orca ownership of the Hermes startup query and TUI mode', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'automation prompt',
      cmdOverrides: { hermes: 'hermes --query override --cli' },
      agentArgs: '-q=second-override --query=third-override -qfourth-override --tui',
      platform: 'linux'
    })

    const script = unwrapPosixShellScript(plan?.launchCommand)
    expect(script.match(/--query=/g)).toHaveLength(1)
    expect(script).not.toContain('override')
    expect(script).not.toContain("'--cli'")
    expect(script.match(/'--tui'/g)).toHaveLength(1)
    expect(plan?.env?.ORCA_HERMES_STARTUP_QUERY).toBe('automation prompt')
  })

  it('preserves wrapper tokens before the Hermes executable', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: 'uv run hermes --tui' },
      platform: 'linux'
    })

    expect(unwrapPosixShellScript(plan?.launchCommand)).toContain("'uv' 'run' 'hermes' 'chat'")
  })

  it('selects the final Hermes executable token in a wrapper', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: 'sudo -u hermes hermes --tui' },
      platform: 'linux'
    })

    expect(unwrapPosixShellScript(plan?.launchCommand)).toContain(
      "'sudo' '-u' 'hermes' 'hermes' 'chat'"
    )
  })

  it('selects the wrapped executable when the wrapper and command both name Hermes', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: 'sudo -u hermes hermes chat --tui' },
      platform: 'linux'
    })

    const script = unwrapPosixShellScript(plan?.launchCommand)
    expect(script).toContain("'sudo' '-u' 'hermes' 'hermes' 'chat'")
    expect(script.match(/'chat'/g)).toHaveLength(1)
  })

  it('does not mistake a Hermes option value for a wrapped executable', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: 'hermes chat --resume hermes --tui' },
      platform: 'linux'
    })

    const script = unwrapPosixShellScript(plan?.launchCommand)
    expect(script.match(/'chat'/g)).toHaveLength(1)
    expect(script).toContain("'--resume' 'hermes'")
  })

  it('preserves POSIX environment-assignment command prefixes', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run it',
      cmdOverrides: { hermes: 'HERMES_HOME=/tmp/test uv run hermes --tui' },
      platform: 'linux'
    })

    expect(unwrapPosixShellScript(plan?.launchCommand)).toContain(
      "'env' 'HERMES_HOME=/tmp/test' 'uv' 'run' 'hermes' 'chat'"
    )
  })

  it('rejects a Hermes command override with no identifiable executable', () => {
    expect(
      buildAgentStartupPlan({
        agent: 'hermes',
        prompt: 'run it',
        cmdOverrides: { hermes: 'custom-agent --tui' },
        platform: 'linux'
      })
    ).toBeNull()
  })

  it('rejects Hermes queries that exceed the safe Windows environment limit', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'x'.repeat(24_000),
      cmdOverrides: {},
      platform: 'win32'
    })

    expect(plan).toBeNull()
  })

  it.each(['quote "this"', 'print %PATH%', 'toggle !feature!', 'inspect C:\\repo\\'])(
    'keeps a complex cmd Hermes query out of command text: %s',
    (prompt) => {
      const plan = buildAgentStartupPlan({
        agent: 'hermes',
        prompt,
        cmdOverrides: {},
        platform: 'win32',
        shell: 'cmd'
      })

      expect(plan?.launchCommand).not.toContain(prompt)
      expect(plan?.env?.ORCA_HERMES_STARTUP_QUERY).toBe(prompt)
    }
  )

  it('uses the Windows remote default shell for SSH Hermes queries', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'run remotely',
      cmdOverrides: {},
      platform: 'win32',
      isRemote: true
    })

    expect(unwrapPowerShellScript(plan?.launchCommand)).toContain(
      "& 'hermes' 'chat' \"--query=$orcaHermesNativeQuery\" '--tui'"
    )
  })

  it('measures POSIX Hermes query limits in UTF-8 bytes', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: '界'.repeat(50_000),
      cmdOverrides: {},
      platform: 'linux'
    })

    expect(plan).toBeNull()
  })

  it('keeps empty Hermes launches on the interactive TUI command', () => {
    const plan = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: '',
      cmdOverrides: {},
      platform: 'linux',
      allowEmptyPromptLaunch: true
    })

    expect(plan?.launchCommand).toBe('hermes --tui')
    expect(plan?.followupPrompt).toBeNull()
  })
})

describe('hermes resume plans', () => {
  const providerSession = { key: 'session_id' as const, id: 'fixture-hermes-A' }

  it('resumes the exact session from the default TUI command and keeps the launch env', () => {
    const plan = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: {},
      agentEnv: { HERMES_HOME: '/tmp/hermes-fixture-home' },
      platform: 'linux'
    })

    expect(plan?.launchCommand).toBe("hermes --tui '--resume' 'fixture-hermes-A'")
    expect(plan?.env).toEqual({ HERMES_HOME: '/tmp/hermes-fixture-home' })
    expect(plan?.expectedProcess).toBe('hermes')
    expect(plan?.followupPrompt).toBeNull()
  })

  it('quotes the Hermes resume id for cmd.exe tabs', () => {
    const plan = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: {},
      platform: 'win32',
      shell: 'cmd'
    })

    expect(plan?.launchCommand).toBe('hermes --tui "--resume" "fixture-hermes-A"')
  })

  it('captures launch args for resume even when the prompt rode on the startup query', () => {
    // Why: the query launch splices `--model` after `chat` itself, so the resolved base command
    // omits it; a cold `--resume` reuses the captured command verbatim and must not lose it.
    const launch = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'first turn',
      cmdOverrides: {},
      agentArgs: '--model test-model',
      agentEnv: { HERMES_HOME: '/tmp/hermes-fixture-home' },
      platform: 'linux'
    })
    expect(launch?.launchConfig).toEqual({
      agentCommand: "hermes --tui '--model' 'test-model'",
      agentArgs: '--model test-model',
      agentEnv: { HERMES_HOME: '/tmp/hermes-fixture-home' }
    })

    const resume = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: {},
      agentCommand: launch?.launchConfig.agentCommand,
      agentArgs: launch?.launchConfig.agentArgs,
      agentEnv: launch?.launchConfig.agentEnv,
      platform: 'linux'
    })
    expect(resume?.launchCommand).toBe(
      "hermes --tui '--model' 'test-model' '--resume' 'fixture-hermes-A'"
    )
    expect(resume?.launchCommand).not.toContain('--query')
    expect(resume?.env).toEqual({ HERMES_HOME: '/tmp/hermes-fixture-home' })
  })

  it('never carries a configured stale query into the captured resume context', () => {
    // Why: the prompted launch refuses the configured `--query` (Orca submits its own fresh prompt),
    // so the captured context a cold `--resume` reuses — locally through agentCommand, on a remote
    // host through agentArgs — must not resurrect it while keeping --model/--profile.
    const launch = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'fresh prompt',
      cmdOverrides: {},
      agentArgs: '--query stale-prompt --model test-model --profile chat',
      agentEnv: { HERMES_HOME: '/tmp/hermes-fixture-home' },
      platform: 'linux'
    })
    expect(unwrapPosixShellScript(launch?.launchCommand)).toContain(
      "'chat' \"--query=${__orca_hermes_startup_query}\" '--model' 'test-model' '--profile' 'chat' '--tui'"
    )
    expect(launch?.launchConfig).toEqual({
      agentCommand: "hermes --tui '--model' 'test-model' '--profile' 'chat'",
      agentArgs: "'--model' 'test-model' '--profile' 'chat'",
      agentEnv: { HERMES_HOME: '/tmp/hermes-fixture-home' }
    })

    const localResume = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: {},
      agentCommand: launch?.launchConfig.agentCommand,
      agentArgs: launch?.launchConfig.agentArgs,
      agentEnv: launch?.launchConfig.agentEnv,
      platform: 'linux'
    })
    // Why: a remote host rebuilds the resume from the record's agentArgs and its own override.
    const hostResume = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: {},
      agentArgs: launch?.launchConfig.agentArgs,
      platform: 'linux'
    })
    for (const resume of [localResume, hostResume]) {
      expect(resume?.launchCommand).toBe(
        "hermes --tui '--model' 'test-model' '--profile' 'chat' '--resume' 'fixture-hermes-A'"
      )
      expect(resume?.launchCommand).not.toContain('stale-prompt')
      expect(resume?.env?.ORCA_HERMES_STARTUP_QUERY).toBeUndefined()
    }
  })

  it.each([
    '--query stale-prompt',
    '--query=stale-prompt',
    '-q stale-prompt',
    '-q=stale-prompt',
    '-qstale-prompt',
    '--cli',
    '--tui'
  ])('drops the Orca-owned configured token %j from the captured resume context', (owned) => {
    const launch = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'fresh prompt',
      cmdOverrides: {},
      agentArgs: `${owned} --model test-model`,
      platform: 'linux'
    })

    expect(launch?.launchConfig.agentCommand).toBe("hermes --tui '--model' 'test-model'")
    expect(launch?.launchConfig.agentArgs).toBe("'--model' 'test-model'")
    const hostResume = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: {},
      agentArgs: launch?.launchConfig.agentArgs,
      platform: 'linux'
    })
    expect(hostResume?.launchCommand).toBe(
      "hermes --tui '--model' 'test-model' '--resume' 'fixture-hermes-A'"
    )
  })

  it('keeps a clean command override and its configured args byte-identical in the capture', () => {
    const launch = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'fresh prompt',
      cmdOverrides: { hermes: 'HERMES_HOME=/tmp/test uv run hermes --tui' },
      agentArgs: '--provider copilot chat --yolo',
      platform: 'linux'
    })

    // Why: `chat` here is a subcommand the user configured, not an Orca-owned token — only
    // query/mode tokens are removed, never a token by its spelling alone.
    expect(launch?.launchConfig).toEqual({
      agentCommand:
        "HERMES_HOME=/tmp/test uv run hermes --tui '--provider' 'copilot' 'chat' '--yolo'",
      agentArgs: '--provider copilot chat --yolo',
      agentEnv: {}
    })
  })

  it('rebuilds a command override that carries Orca-owned query and mode tokens', () => {
    const launch = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'fresh prompt',
      cmdOverrides: { hermes: 'hermes --query override --cli' },
      agentArgs: '--model test-model',
      platform: 'linux'
    })

    expect(launch?.launchConfig.agentCommand).toBe("'hermes' '--tui' '--model' 'test-model'")
    expect(launch?.launchConfig.agentArgs).toBe('--model test-model')
    const resume = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: { hermes: 'hermes --query override --cli' },
      agentCommand: launch?.launchConfig.agentCommand,
      agentArgs: launch?.launchConfig.agentArgs,
      platform: 'linux'
    })
    expect(resume?.launchCommand).toBe(
      "'hermes' '--tui' '--model' 'test-model' '--resume' 'fixture-hermes-A'"
    )
    expect(resume?.launchCommand).not.toContain('override')
    expect(resume?.launchCommand).not.toContain('--cli')
  })

  it('quotes the sanitized resume context for cmd.exe tabs', () => {
    const launch = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: 'fresh prompt',
      cmdOverrides: {},
      agentArgs: '-q=stale-prompt --model test-model',
      platform: 'win32',
      shell: 'cmd'
    })

    expect(launch?.launchConfig.agentCommand).toBe('hermes --tui "--model" "test-model"')
    expect(launch?.launchConfig.agentArgs).toBe('"--model" "test-model"')
    const resume = buildAgentResumeStartupPlan({
      agent: 'hermes',
      providerSession,
      cmdOverrides: {},
      agentCommand: launch?.launchConfig.agentCommand,
      agentArgs: launch?.launchConfig.agentArgs,
      platform: 'win32',
      shell: 'cmd'
    })
    expect(resume?.launchCommand).toBe(
      'hermes --tui "--model" "test-model" "--resume" "fixture-hermes-A"'
    )
  })

  it('fails closed instead of capturing a resume context from untokenizable args', () => {
    expect(
      buildAgentStartupPlan({
        agent: 'hermes',
        prompt: 'fresh prompt',
        cmdOverrides: {},
        agentArgs: "--model 'unterminated",
        platform: 'linux'
      })
    ).toBeNull()
  })

  it('leaves promptless Hermes launches and other agents untouched', () => {
    const promptless = buildAgentStartupPlan({
      agent: 'hermes',
      prompt: '',
      cmdOverrides: {},
      agentArgs: '--cli --model test-model',
      platform: 'linux',
      allowEmptyPromptLaunch: true
    })
    // Why: without a prompt Orca runs the configured args verbatim, so the capture mirrors that launch.
    expect(promptless?.launchCommand).toBe("hermes --tui '--cli' '--model' 'test-model'")
    expect(promptless?.launchConfig.agentCommand).toBe(
      "hermes --tui '--cli' '--model' 'test-model'"
    )

    const codex = buildAgentStartupPlan({
      agent: 'codex',
      prompt: 'fresh prompt',
      cmdOverrides: {},
      agentArgs: '--query stale-prompt',
      platform: 'linux'
    })
    expect(codex?.launchConfig).toEqual({
      agentCommand: "codex '--query' 'stale-prompt'",
      agentArgs: '--query stale-prompt',
      agentEnv: {}
    })
  })
})
