const PENS = new Map([['Claude', 'claude'], ['Codex', 'codex'], ['Cursor', 'cursor'], ['Gemini', 'gemini'], ['Copilot', 'copilot']])

export const penClass = (actor: string | null): string => `pen pen-${PENS.get(actor ?? '') ?? 'anyone'}`
