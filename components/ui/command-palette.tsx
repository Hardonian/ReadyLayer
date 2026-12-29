'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  DEFAULT_COMMAND_PALETTE_ITEMS,
  searchCommandPalette,
  type CommandPaletteItem,
} from '@/lib/experience/cutting-edge-ux'

interface CommandPaletteProps {
  items?: CommandPaletteItem[]
}

/**
 * Keyboard-first Command Palette (`⌘K` / `Ctrl+K`) (#89)
 */
export function CommandPalette({
  items = DEFAULT_COMMAND_PALETTE_ITEMS,
}: CommandPaletteProps): React.JSX.Element | null {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const filtered = useMemo(() => searchCommandPalette(query, items), [query, items])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen((prev) => !prev)
        setQuery('')
        setActiveIndex(0)
      } else if (event.key === 'Escape') {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  if (!open) return null

  const selectItem = (item: CommandPaletteItem): void => {
    setOpen(false)
    if (item.href) {
      router.push(item.href)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-24 px-4"
      role="dialog"
      aria-modal="true"
      aria-label="ReadyLayer Command Palette"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-border bg-background shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-border px-4 py-3">
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIndex((prev) => Math.min(filtered.length - 1, prev + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIndex((prev) => Math.max(0, prev - 1))
              } else if (e.key === 'Enter' && filtered[activeIndex]) {
                e.preventDefault()
                selectItem(filtered[activeIndex])
              }
            }}
            placeholder="Search ReadyLayer routes, decision hashes, policies... (Esc to close)"
            className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </div>

        <ul className="max-h-72 overflow-y-auto divide-y divide-border/50">
          {filtered.length === 0 ? (
            <li className="px-4 py-6 text-center text-sm text-muted-foreground">
              No matching governance commands found.
            </li>
          ) : (
            filtered.map((item, idx) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => selectItem(item)}
                  className={`flex w-full items-center justify-between px-4 py-2.5 text-left text-sm transition-colors ${
                    idx === activeIndex
                      ? 'bg-accent text-accent-foreground'
                      : 'hover:bg-accent/50 text-foreground'
                  }`}
                >
                  <span>{item.title}</span>
                  <span className="text-xs text-muted-foreground">{item.category}</span>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  )
}
