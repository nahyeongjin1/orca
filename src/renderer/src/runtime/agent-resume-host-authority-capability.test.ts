import { describe, expect, it } from 'vitest'
import { RESUMABLE_TUI_AGENTS } from '../../../shared/agent-session-resume'
import {
  AGENT_SESSION_HERMES_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_KIMI_RESUME_RUNTIME_CAPABILITY,
  AGENT_SESSION_OMP_RESUME_PATH_RUNTIME_CAPABILITY,
  RUNTIME_CAPABILITIES
} from '../../../shared/protocol-version'
import { agentResumeHostAuthorityCapability } from './agent-resume-host-authority-capability'

describe('agentResumeHostAuthorityCapability', () => {
  it('gates Kimi resume behind its own capability', () => {
    expect(agentResumeHostAuthorityCapability('kimi')).toBe(
      AGENT_SESSION_KIMI_RESUME_RUNTIME_CAPABILITY
    )
  })

  it('gates Hermes resume behind its own capability', () => {
    // Why: hermes joined RESUMABLE_TUI_AGENTS after the Kimi gate shipped, so an older host
    // rejects it from ensureAgentSession's enum with invalid_argument, which the launch
    // fallback does not retry on. The literal pins the wire name a released host advertises.
    expect(AGENT_SESSION_HERMES_RESUME_RUNTIME_CAPABILITY).toBe('agent-session.hermes-resume.v1')
    expect(agentResumeHostAuthorityCapability('hermes')).toBe(
      AGENT_SESSION_HERMES_RESUME_RUNTIME_CAPABILITY
    )
  })

  it('keeps the OMP resume-path gate', () => {
    expect(agentResumeHostAuthorityCapability('omp')).toBe(
      AGENT_SESSION_OMP_RESUME_PATH_RUNTIME_CAPABILITY
    )
  })

  it('leaves agents shipped with host authority on the generic probe', () => {
    expect(agentResumeHostAuthorityCapability('codex')).toBeUndefined()
    expect(agentResumeHostAuthorityCapability(null)).toBeUndefined()
    expect(agentResumeHostAuthorityCapability(undefined)).toBeUndefined()
  })

  it('advertises the Kimi resume capability from the host', () => {
    expect(RUNTIME_CAPABILITIES).toContain(AGENT_SESSION_KIMI_RESUME_RUNTIME_CAPABILITY)
  })

  it('advertises the Hermes resume capability from the host', () => {
    expect(RUNTIME_CAPABILITIES).toContain('agent-session.hermes-resume.v1')
  })

  it('pins the gate for every resumable agent so a new member is a deliberate decision', () => {
    // Why: silently defaulting a newly resumable agent to the generic probe is the exact skew
    // failure this module exists to prevent — the mapping must be reviewed, not inherited.
    expect(
      Object.fromEntries(
        RESUMABLE_TUI_AGENTS.map((agent) => [agent, agentResumeHostAuthorityCapability(agent)])
      )
    ).toEqual({
      claude: undefined,
      codex: undefined,
      gemini: undefined,
      antigravity: undefined,
      opencode: undefined,
      pi: undefined,
      'mimo-code': undefined,
      droid: undefined,
      grok: undefined,
      devin: undefined,
      'prime-agent': undefined,
      copilot: undefined,
      omp: AGENT_SESSION_OMP_RESUME_PATH_RUNTIME_CAPABILITY,
      kimi: AGENT_SESSION_KIMI_RESUME_RUNTIME_CAPABILITY,
      hermes: AGENT_SESSION_HERMES_RESUME_RUNTIME_CAPABILITY
    })
  })
})
