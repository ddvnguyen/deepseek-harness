/**
 * Model-facing `a2ui_render` tool (M-884).
 *
 * Agents call this to emit an interactive A2UI v1.0 surface without inline
 * fence markup. Arguments are validated against the same trusted-catalog
 * envelope gate the browser renderer uses (unknown components, untrusted
 * catalog ids and unsupported versions fail here as ToolArgsError), and the
 * recorded call arguments are the surface source the `a2ui_render` tool row
 * renders. The result only reports the produced surface id and component
 * count, so the model gets a compact acknowledgement.
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ValidatedA2uiPayload } from '@deepseek-ai/dsh-client-ui-a2ui/src/types.ts'
import { validateA2uiValue } from '@deepseek-ai/dsh-client-ui-a2ui/src/types.js'
import { registerA2uiSkill } from './skill.ts'

/** Cordis plugin name. */
export const name = 'tool-a2ui-render'

/** Services required to register the tool and its bundled skill. */
export const inject = ['tools', 'skills']

function surfaceSummary(payload: ValidatedA2uiPayload): { surfaceId: string; components: number } {
  let surfaceId = 'a2ui'
  let components = 0
  for (const message of payload.messages) {
    const create = message.createSurface as { surfaceId?: unknown } | undefined
    if (typeof create?.surfaceId === 'string') surfaceId = create.surfaceId
    const update = message.updateComponents as { surfaceId?: unknown; components?: unknown } | undefined
    if (typeof update?.surfaceId === 'string') surfaceId = update.surfaceId
    if (Array.isArray(update?.components)) components += update.components.length
  }
  return { surfaceId, components }
}

/**
 * Register `a2ui_render` for model and PTC callers.
 * @param ctx - tool registry context.
 */
export function apply(ctx: Context): void {
  registerA2uiSkill(ctx)
  ctx.tools.register(defineTool({
    name: 'a2ui_render',
    description: 'Render a structured, interactive A2UI v1.0 surface in the chat client. Pass the A2UI messages array: createSurface ({surfaceId}), updateComponents ({surfaceId, components}), and updateDataModel ({surfaceId, path, value}) as needed. Use only components from the trusted catalog (Column, Row, Card, Text, Badge, Metric, DataTable, DiffSummary, Tabs, Divider, AcEvidenceReport, Button, TextField, Select, Checkbox, Form). Buttons and forms submit userAction events back to the session as steering messages. Prefer this tool over a large inline ```a2ui fence when presenting interactive forms or evidence tables.',
    parameters: {
      messages: {
        type: 'array',
        items: { type: 'json' },
        required: true,
        description: 'A2UI v1.0 messages. Component ids must be UAX #31 identifiers (letters, digits, _, $); the root component id is "root".',
      },
      title: {
        type: 'string',
        description: 'Optional short title shown above the surface.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          surfaceId: { type: 'string', required: true },
          components: { type: 'integer', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args) {
      const validated = validateA2uiValue({ messages: args.messages })
      if (!validated.ok) {
        throw new ToolArgsError([`${validated.diagnosis.code}: ${validated.diagnosis.message}`])
      }
      return Promise.resolve(surfaceSummary(validated.payload))
    },
    presentCall: args => ({ card: 'generic', title: 'a2ui_render', rawInput: args }),
  }))
}
