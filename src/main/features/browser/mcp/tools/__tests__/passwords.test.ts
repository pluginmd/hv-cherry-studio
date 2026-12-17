import { describe, expect, it, vi } from 'vitest'

import type { BrowserPasswordManager } from '../../../passwords/BrowserPasswordManager'
import type { BrowserController } from '../../browserController'
import { handleFillCredential, handleListSavedCredentials } from '../passwords'

function createController(manager: BrowserPasswordManager, url = 'https://app.example.com/login') {
  const guest = {
    id: 12,
    isDestroyed: () => false,
    getURL: () => url,
    getTitle: () => 'Login'
  } as unknown as Electron.WebContents

  const session = {
    guest,
    pendingDialog: undefined,
    run: async <T>(fn: () => Promise<T>) => fn(),
    takeEvents: () => ({})
  }

  return {
    guest,
    controller: {
      getSession: vi.fn(async () => ({ tabId: 'tab-1', session })),
      takeNewTabId: vi.fn(async () => undefined),
      getPasswordManager: () => manager
    } as unknown as BrowserController
  }
}

describe('browser MCP password tools', () => {
  it('list_saved_credentials returns zero-plaintext non-blocked summaries and rejects privateMode', async () => {
    const manager = {
      listSummaries: vi.fn(async () => ({
        supported: true,
        credentials: [
          {
            id: 'cred-1',
            origin: 'https://app.example.com',
            username: 'alice@example.com',
            displayName: 'Example',
            createdAt: 1000,
            lastUsedAt: 2000,
            blockedByUser: false,
            password: 'MUST_NEVER_BE_RETURNED'
          },
          {
            id: 'cred-blocked',
            origin: 'https://app.example.com',
            username: 'blocked',
            createdAt: 1000,
            blockedByUser: true
          }
        ]
      }))
    } as unknown as BrowserPasswordManager

    const { controller } = createController(manager)
    const privateRes = await handleListSavedCredentials(controller, { privateMode: true })
    expect(privateRes.isError).toBe(true)

    const res = await handleListSavedCredentials(controller, {})
    expect(res.isError).toBe(false)
    const text = (res.content[0] as { type: 'text'; text: string }).text
    expect(text).not.toContain('MUST_NEVER_BE_RETURNED')
    expect(text).not.toContain('cred-blocked')
    const parsed = JSON.parse(text) as {
      ok: boolean
      credentials: Array<Record<string, unknown>>
    }
    expect(parsed.ok).toBe(true)
    expect(parsed.credentials).toEqual([
      {
        id: 'cred-1',
        origin: 'https://app.example.com',
        username: 'alice@example.com',
        displayName: 'Example',
        createdAt: 1000,
        lastUsedAt: 2000
      }
    ])
  })

  it('fill_credential delegates to BrowserPasswordManager without returning plaintext and rejects privateMode', async () => {
    const manager = {
      fillSavedCredentialForAgent: vi.fn(async () => ({ filled: true }))
    } as unknown as BrowserPasswordManager

    const { controller, guest } = createController(manager)
    const privateRes = await handleFillCredential(controller, { credentialId: 'cred-1', privateMode: true })
    expect(privateRes.isError).toBe(true)

    const res = await handleFillCredential(controller, { credentialId: 'cred-1', submit: true })
    expect(manager.fillSavedCredentialForAgent).toHaveBeenCalledWith(guest, {
      credentialId: 'cred-1',
      frameId: undefined,
      submit: true
    })
    const parsed = JSON.parse((res.content[0] as { type: 'text'; text: string }).text) as Record<string, unknown>
    expect(parsed.filled).toBe(true)
    expect('password' in parsed).toBe(false)
  })
})
