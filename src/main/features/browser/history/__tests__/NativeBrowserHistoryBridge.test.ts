import { EventEmitter } from 'node:events'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'

const {
  cacheGetPersist,
  cacheSetPersist,
  historyList,
  historyClear,
  historyDelete,
  historyDeleteByIds,
  historyImportVisits,
  notifyChange
} = vi.hoisted(() => ({
  cacheGetPersist: vi.fn(),
  cacheSetPersist: vi.fn(),
  historyList: vi.fn(),
  historyClear: vi.fn(),
  historyDelete: vi.fn(),
  historyDeleteByIds: vi.fn((ids: string[]) => ids.length),
  historyImportVisits: vi.fn(),
  notifyChange: vi.fn()
}))

vi.mock('@application', () => ({
  application: {
    get: vi.fn((token: string) => {
      if (token === 'CacheService') {
        return {
          getPersist: cacheGetPersist,
          setPersist: cacheSetPersist
        }
      }
      throw new Error(`Unexpected token: ${token}`)
    })
  }
}))

vi.mock('@data/services/BrowserHistoryService', () => ({
  browserHistoryService: {
    list: historyList,
    clear: historyClear,
    delete: historyDelete,
    deleteByIds: historyDeleteByIds,
    importVisits: historyImportVisits
  }
}))

vi.mock('@data/dataApiDataChange', () => ({
  notifyDataApiDataChange: notifyChange
}))

import { NativeBrowserHistoryBridge } from '../NativeBrowserHistoryBridge'

const ORIGINAL_VERSIONS_DESCRIPTOR = Object.getOwnPropertyDescriptor(process, 'versions')

function stubProcessVersions(extra: Record<string, string | undefined>) {
  const base = { ...(ORIGINAL_VERSIONS_DESCRIPTOR?.value ?? process.versions) }
  delete (base as Record<string, string | undefined>)['cherry-browser-api']
  Object.defineProperty(process, 'versions', {
    value: { ...base, ...extra },
    configurable: true
  })
}

describe('NativeBrowserHistoryBridge', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    cacheGetPersist.mockImplementation((key: string) => {
      if (key === 'browser.history_migrated') return false
      if (key === 'browser.favicons') return { 'https://example.com': 'data:image/png;base64,fav' }
      return undefined
    })
    historyList.mockReturnValue({ items: [], hasMore: false, nextCursor: null })
  })

  afterEach(() => {
    if (ORIGINAL_VERSIONS_DESCRIPTOR) {
      Object.defineProperty(process, 'versions', ORIGINAL_VERSIONS_DESCRIPTOR)
    }
  })

  it('enables native session.history, forwards events, migrates legacy rows once, and enriches favicons', async () => {
    stubProcessVersions({ 'cherry-browser-api': '1.1.0' })
    const historyApi = Object.assign(new EventEmitter(), {
      enable: vi.fn(),
      query: vi.fn(async () => [
        {
          id: '10',
          url: 'https://example.com/docs',
          title: 'Example Docs',
          lastVisitTime: 1_700_000_000_000,
          visitCount: 5,
          typedCount: 2
        }
      ]),
      autocomplete: vi.fn(async () => [
        {
          id: '10',
          url: 'https://example.com/docs',
          title: 'Example Docs',
          lastVisitTime: 1_700_000_000_000,
          visitCount: 5,
          typedCount: 2
        }
      ]),
      getVisits: vi.fn(async () => []),
      addUrl: vi.fn(async () => {}),
      deleteUrl: vi.fn(async () => {}),
      deleteRange: vi.fn(async () => {}),
      deleteAll: vi.fn(async () => {})
    })
    const ses = { history: historyApi } as unknown as Electron.Session

    historyList.mockReturnValueOnce({
      items: [{ id: 'legacy-1', url: 'https://legacy.test/', title: 'Legacy', visitedAt: 1_699_000_000_000 }],
      hasMore: false,
      nextCursor: null
    })

    const bridge = new NativeBrowserHistoryBridge()
    const detach = bridge.attachSession(ses)

    expect(bridge.isNativeActive).toBe(true)
    expect(historyApi.enable).toHaveBeenCalledWith({ recordWebviews: true })

    await bridge.migrateLegacyHistoryIfNeeded()
    await bridge.migrateLegacyHistoryIfNeeded()

    expect(historyApi.addUrl).toHaveBeenCalledTimes(1)
    expect(historyApi.addUrl).toHaveBeenCalledWith({
      url: 'https://legacy.test/',
      title: 'Legacy',
      visitTime: 1_699_000_000_000,
      transition: 'imported'
    })
    expect(cacheSetPersist).toHaveBeenCalledWith('browser.history_migrated', true)
    expect(historyDeleteByIds).toHaveBeenCalledWith(['legacy-1'])

    historyApi.emit('visited', { url: 'https://example.com/docs' })
    historyApi.emit('visit-removed', { urls: ['https://example.com/docs'], allHistory: false })
    expect(notifyChange).toHaveBeenCalledTimes(2)
    expect(notifyChange).toHaveBeenCalledWith([{ endpoint: '/browser-visits', kind: 'membership' }])

    const suggested = await bridge.autocomplete('exam', 5)
    expect(historyApi.autocomplete).toHaveBeenCalledWith('exam', 5)
    expect(suggested[0]?.favicon).toBe('data:image/png;base64,fav')

    const searched = await bridge.search({ query: 'docs', limit: 15, startTime: 100, endTime: 200 })
    expect(historyApi.query).toHaveBeenCalledWith({
      text: 'docs',
      maxResults: 15,
      startTime: 100,
      endTime: 200
    })
    expect(searched[0]?.favicon).toBe('data:image/png;base64,fav')

    historyApi.query.mockResolvedValueOnce([
      {
        id: '10',
        url: 'https://example.com/docs',
        title: 'Example Docs',
        lastVisitTime: 1_700_000_000_000,
        visitCount: 5,
        typedCount: 2
      },
      {
        id: '11',
        url: 'https://example.com/second',
        title: 'Second',
        lastVisitTime: 1_699_000_000_000,
        visitCount: 1,
        typedCount: 0
      }
    ])
    const listed = await bridge.listVisits({ offset: 0, limit: 1 })
    expect(listed.hasMore).toBe(true)
    expect(listed.nextCursor).toBe('1699999999999')
    expect(listed.items).toHaveLength(1)
    expect(z.uuid().safeParse(listed.items[0].id).success).toBe(true)
    expect(listed.items[0]).toMatchObject({
      url: 'https://example.com/docs',
      title: 'Example Docs',
      source: 'native',
      favicon: 'data:image/png;base64,fav'
    })

    await bridge.deleteVisitById(listed.items[0].id)
    expect(historyApi.deleteUrl).toHaveBeenCalledWith('https://example.com/docs')

    const importedCount = await bridge.importVisits([
      { url: 'https://imported.example/', title: 'Imported', visitedAt: 1_698_000_000_000, source: 'chrome' },
      { url: 'javascript:alert(1)', title: 'Bad', visitedAt: 1_698_000_000_000, source: 'chrome' }
    ])
    expect(importedCount).toBe(1)
    expect(historyImportVisits).not.toHaveBeenCalled()
    expect(historyApi.addUrl).toHaveBeenCalledWith({
      url: 'https://imported.example/',
      title: 'Imported',
      visitTime: 1_698_000_000_000,
      transition: 'imported'
    })

    await bridge.clear()
    expect(historyApi.deleteAll).toHaveBeenCalledTimes(1)
    expect(historyClear).toHaveBeenCalledTimes(1)

    detach()
    expect(bridge.isNativeActive).toBe(false)
    historyApi.emit('visited', { url: 'https://example.com/after-detach' })
    expect(notifyChange).toHaveBeenCalledTimes(2)
  })

  it('falls back cleanly to SQLite BrowserHistoryService on upstream Electron without session.history', async () => {
    stubProcessVersions({})
    const ses = {} as Electron.Session

    historyList.mockReturnValue({
      items: [
        {
          id: 'row-1',
          url: 'https://older.example/',
          title: 'Older',
          visitedAt: 500,
          favicon: 'data:image/png;base64,old'
        },
        {
          id: 'row-2',
          url: 'https://in-range.example/',
          title: 'In Range',
          visitedAt: 1500
        }
      ],
      hasMore: false,
      nextCursor: null
    })

    const bridge = new NativeBrowserHistoryBridge()
    const detach = bridge.attachSession(ses)

    expect(bridge.isNativeActive).toBe(false)

    const ac = await bridge.autocomplete('range', 5)
    expect(historyList).toHaveBeenCalledWith({ search: 'range', limit: 5, offset: 0 })
    expect(ac).toHaveLength(2)

    const searched = await bridge.search({ query: 'example', limit: 10, startTime: 1000, endTime: 2000 })
    expect(historyList).toHaveBeenCalledWith(
      { search: 'example', limit: 10, offset: 0 },
      { startTime: 1000, endTime: 2000 }
    )
    expect(searched).toEqual([
      {
        id: 'row-2',
        url: 'https://in-range.example/',
        title: 'In Range',
        lastVisitTime: 1500,
        visitCount: 1,
        typedCount: 0
      }
    ])

    await bridge.clear()
    expect(historyClear).toHaveBeenCalledTimes(1)
    detach()
  })

  it('retries interrupted legacy migration idempotently without losing or duplicating rows', async () => {
    stubProcessVersions({ 'cherry-browser-api': '1.1.0' })
    const rows = [
      { id: 'r1', url: 'https://one.example/', title: 'One', visitedAt: 100 },
      { id: 'r2', url: 'https://two.example/', title: 'Two', visitedAt: 200 }
    ]
    const added: string[] = []
    let failSecond = true

    historyList.mockImplementation(() => ({
      items: [...rows],
      hasMore: false,
      nextCursor: undefined
    }))
    historyDeleteByIds.mockImplementation((ids: string[]) => {
      for (const id of ids) {
        const idx = rows.findIndex((r) => r.id === id)
        if (idx !== -1) rows.splice(idx, 1)
      }
      return ids.length
    })

    const historyApi = Object.assign(new EventEmitter(), {
      enable: vi.fn(),
      query: vi.fn(async () => []),
      autocomplete: vi.fn(async () => []),
      getVisits: vi.fn(async () => []),
      addUrl: vi.fn(async (entry: { url: string }) => {
        if (failSecond && entry.url === 'https://two.example/') {
          failSecond = false
          throw new Error('DB write failed')
        }
        added.push(entry.url)
      }),
      deleteUrl: vi.fn(async () => {}),
      deleteRange: vi.fn(async () => {}),
      deleteAll: vi.fn(async () => {})
    })

    const bridge = new NativeBrowserHistoryBridge()
    bridge.attachSession({ history: historyApi } as unknown as Electron.Session)

    await expect(bridge.migrateLegacyHistoryIfNeeded()).rejects.toThrow('DB write failed')
    expect(added).toEqual(['https://one.example/'])
    expect(rows.map((r) => r.id)).toEqual(['r2'])
    expect(cacheSetPersist).not.toHaveBeenCalledWith('browser.history_migrated', true)

    await expect(bridge.migrateLegacyHistoryIfNeeded()).resolves.toEqual({ migrated: 1, skipped: false })
    expect(added).toEqual(['https://one.example/', 'https://two.example/'])
    expect(rows).toEqual([])
    expect(cacheSetPersist).toHaveBeenCalledWith('browser.history_migrated', true)
  })
})
