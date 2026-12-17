import type { WebviewTag } from 'electron'
import { KeyRound, X } from 'lucide-react'
import type { RefObject } from 'react'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button, Popover, PopoverAnchor, PopoverContent } from '@cherrystudio/ui'
import { loggerService } from '@logger'
import { ipcApi, useIpcOn } from '@renderer/ipc'
import type { BrowserPasswordSavePrompt } from '@shared/ipc/schemas/browser'

import { extractHost, getSafeWebviewId } from './WebviewSiteInfo'

const logger = loggerService.withContext('WebviewPasswordPrompt')

interface Props {
  webviewRef: RefObject<WebviewTag | null>
  isWebviewReady: boolean
  isHostActive: boolean
  suppressed?: boolean
}

export function WebviewPasswordPrompt({ webviewRef, isWebviewReady, isHostActive, suppressed = false }: Props) {
  const { t } = useTranslation()
  const [prompts, setPrompts] = useState<BrowserPasswordSavePrompt[]>([])
  const [responding, setResponding] = useState(false)

  useIpcOn('browser.passwords.save_prompt', (payload) => {
    const webviewId = getSafeWebviewId(webviewRef.current)
    if (!webviewId || payload.webviewId !== webviewId) return
    setPrompts((current) =>
      current.some((item) => item.promptId === payload.promptId) ? current : [...current, payload]
    )
  })

  useIpcOn('browser.passwords.save_prompt_cleared', (payload) => {
    const webviewId = getSafeWebviewId(webviewRef.current)
    if (webviewId && payload.webviewId !== webviewId) return
    setPrompts((current) => current.filter((item) => item.promptId !== payload.promptId))
  })

  const activePrompt = prompts[0]
  const open = Boolean(activePrompt) && isWebviewReady && isHostActive && !suppressed

  const handleRespond = useCallback(
    async (action: 'accept' | 'reject' | 'never') => {
      if (!activePrompt || responding) return
      const promptId = activePrompt.promptId
      setResponding(true)
      try {
        await ipcApi.request('browser.passwords.save_prompt.respond', { promptId, action })
        setPrompts((current) => current.filter((item) => item.promptId !== promptId))
      } catch (error) {
        logger.debug('Failed to respond to password save prompt', { error, promptId, action })
      } finally {
        setResponding(false)
      }
    },
    [activePrompt, responding]
  )

  if (!activePrompt) return null

  const host = extractHost(activePrompt.origin)

  return (
    <Popover open={open}>
      <PopoverAnchor asChild>
        <span aria-hidden className="pointer-events-none absolute top-1/2 left-1 size-5.5 -translate-y-1/2" />
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-[332px] overflow-hidden p-0"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          event.preventDefault()
          void handleRespond('reject')
        }}>
        <div className="flex items-start justify-between gap-2 px-4 pt-3.5 pb-2">
          <div className="flex items-center gap-2">
            <KeyRound size={15} className="shrink-0 text-primary" />
            <p className="font-semibold text-[14px] text-foreground leading-snug">
              {t(activePrompt.isUpdate ? 'webview.passwords.update_title' : 'webview.passwords.save_title')}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={responding}
            className="size-6.5 shrink-0 rounded-full text-muted-foreground shadow-none hover:text-foreground"
            aria-label={t('common.close')}
            onClick={() => void handleRespond('reject')}>
            <X size={15} />
          </Button>
        </div>

        <div className="space-y-1.5 px-4 pb-3.5">
          <p className="truncate font-medium text-muted-foreground text-xs" dir="ltr">
            {host}
          </p>
          <div className="space-y-1 rounded-lg bg-muted/50 px-3 py-2 text-xs">
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">{t('webview.passwords.username')}</span>
              <span className="min-w-0 truncate font-medium text-foreground" dir="ltr">
                {activePrompt.username || t('webview.passwords.no_username')}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted-foreground">{t('webview.passwords.password')}</span>
              <span className="font-mono text-muted-foreground tracking-wider" aria-hidden>
                ••••••••
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-border-subtle border-t px-3 py-2.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={responding}
            className="h-8 rounded-lg px-2.5 font-medium text-muted-foreground text-xs shadow-none hover:text-foreground"
            onClick={() => void handleRespond('never')}>
            {t('webview.passwords.never_for_site')}
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={responding}
              className="h-8 rounded-lg font-medium text-xs shadow-none"
              onClick={() => void handleRespond('reject')}>
              {t('webview.passwords.not_now')}
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={responding}
              className="h-8 rounded-lg font-medium text-xs shadow-none"
              onClick={() => void handleRespond('accept')}>
              {t(activePrompt.isUpdate ? 'webview.passwords.update' : 'webview.passwords.save')}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
