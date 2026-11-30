import { act } from '@testing-library/react'

// Blocks render as views until edited (M31). These helpers read and drive a
// block whichever mode it is in.

// blockEls: every block, in document order, as its view or its textarea.
export function blockEls(prefix = 'Note '): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[aria-label^="${prefix}"][data-block-id]`)]
}

// blockText: what a block holds — the textarea's value, or the view's text
// (the view renders the stored text exactly, brackets included).
export function blockText(el: HTMLElement): string {
  return el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? '').replace(/\u200b/g, '')
}

export function el(id: string): HTMLElement {
  return document.querySelector<HTMLElement>(`[data-block-id="${id}"]`)!
}

// box: the block's textarea (it must be in edit mode).
export function box(id: string): HTMLTextAreaElement {
  return document.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${id}"]`)!
}

// editAt: tap the block into edit mode and put the caret at pos.
export function editAt(id: string, pos: number): HTMLTextAreaElement {
  const e = el(id)
  if (!(e instanceof HTMLTextAreaElement)) act(() => e.click())
  const t = box(id)
  act(() => {
    t.focus()
    t.setSelectionRange(pos, pos)
  })
  return t
}
