/** HOC layer hiding the sidebar New-session row without editing the shell. */
import type { ReactNode } from 'react'
import type { SidebarSessionActionOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import hideCss from './hide-new-session.css?inline'

/** Owner geometry and the wrapped row content. */
export type HideNewSessionProps = SidebarSessionActionOwnerProps & { children: ReactNode }

/**
 * Keep the row's content mounted (its shortcut registration and access stay live)
 * while removing its painted row from layout. The rule hides the shell's row
 * wrapper through the slot anchor, so no hashed shell class is referenced.
 * @param props - The row geometry and the wrapped content.
 * @returns The content with the row-hiding rule attached.
 */
export function HideNewSession({ children }: HideNewSessionProps): ReactNode {
  return <>
    <style>{hideCss}</style>
    {children}
  </>
}
