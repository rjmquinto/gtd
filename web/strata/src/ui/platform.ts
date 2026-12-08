// isMac: Apple keyboards, where Cmd (not Ctrl) is the shortcut modifier and
// Ctrl+K is a text field's "delete to end of line".
export const isMac = (): boolean => /Mac|iPhone|iPad|iPod/.test(navigator.platform)
