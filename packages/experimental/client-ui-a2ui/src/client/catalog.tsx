/**
 * Trusted A2UI catalog for DSH (M-884).
 *
 * Upstream v1.0 layout/content schemas are reused for validation, but every
 * view renders through local React + CSS Modules bound to `--dsw-*` tokens.
 * The catalog is closed: only the components listed in
 * `TRUSTED_A2UI_COMPONENTS` have implementations, and the surface host runs
 * STRICT_VALIDATION so an uncatalogued component is rejected before render.
 * Interactive controls dispatch `event` userActions through the processor's
 * action stream, which the host routes to the active Session as a steer.
 */

import { useState, type ReactNode } from 'react'
import { z } from 'zod'
import { createComponentImplementation, type ReactCatalogComponent } from '@a2ui/react'
import {
  Catalog,
  type ComponentApi,
  type ResolvedChildRef,
} from '@a2ui/web_core'
import {
  A2uiCard,
  A2uiColumn,
  A2uiDivider,
  A2uiRow,
  A2uiTabs,
  A2uiText,
} from '@a2ui/web_core/catalogs/basic/v1'
import {
  ActionSchema,
  ChildSchema,
  DynamicBooleanSchema,
  DynamicStringSchema,
} from '@a2ui/web_core/v1_0'
import { TRUSTED_A2UI_CATALOG_ID } from '../types.ts'
import css from './A2ui.module.css'

type A2uiChild = string | ResolvedChildRef
type BuildChild = (id: string, basePath?: string) => ReactNode

function renderChild(buildChild: BuildChild, child: A2uiChild): ReactNode {
  return typeof child === 'string' ? buildChild(child) : buildChild(child.id, child.basePath)
}

function childKey(child: A2uiChild, index: number): string {
  return typeof child === 'string' ? `${index}:${child}` : `${index}:${child.id}`
}

function childList(children: unknown): readonly A2uiChild[] {
  return Array.isArray(children) ? children as readonly A2uiChild[] : []
}

function textValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}


// ---------------------------------------------------------------------------
// Upstream layout primitives, local views
// ---------------------------------------------------------------------------

/* jscpd:ignore-start -- Column and Row intentionally share the child-list layout */
const ColumnView = createComponentImplementation(A2uiColumn, ({ props, buildChild }) => (
  <div className={css.column}>
    {childList(props.children).map((child, index) => (
      <div key={childKey(child, index)} className={css.rowItem}>{renderChild(buildChild, child)}</div>
    ))}
  </div>
))
/* jscpd:ignore-end */

/* jscpd:ignore-start -- Row mirrors Column's child-list layout */
const RowView = createComponentImplementation(A2uiRow, ({ props, buildChild }) => (
  <div className={css.row}>
    {childList(props.children).map((child, index) => (
      <div key={childKey(child, index)} className={css.rowItem}>{renderChild(buildChild, child)}</div>
    ))}
  </div>
))
/* jscpd:ignore-end */

const CardView = createComponentImplementation(A2uiCard, ({ props, buildChild }) => (
  <div className={css.card}>{buildChild(props.child)}</div>
))

const TextView = createComponentImplementation(A2uiText, ({ props }) => (
  <div className={props.variant === 'caption' ? `${css.text} ${css.caption}` : css.text}>
    {textValue(props.text)}
  </div>
))

const DividerView = createComponentImplementation(A2uiDivider, ({ props }) => (
  props.axis === 'vertical'
    ? <div aria-hidden="true" className={css.dividerVertical} />
    : <hr aria-hidden="true" className={css.divider} />
))

function TabsViewImpl({ tabs, buildChild }: {
  tabs: { title?: unknown; child: string }[]
  buildChild: BuildChild
}): ReactNode {
  const [selected, setSelected] = useState(0)
  const safeSelected = tabs.length === 0 ? 0 : Math.min(selected, tabs.length - 1)
  const active = tabs[safeSelected]
  return (
    <div className={css.tabs}>
      <div role="tablist" className={css.tabList}>
        {tabs.map((tab, index) => (
          <button
            key={tab.child}
            type="button"
            role="tab"
            aria-selected={index === safeSelected}
            onClick={() => { setSelected(index) }}
            className={index === safeSelected ? `${css.tab} ${css.tabActive}` : css.tab}
          >
            {textValue(tab.title)}
          </button>
        ))}
      </div>
      <div role="tabpanel" className={css.surface}>{active ? buildChild(active.child) : null}</div>
    </div>
  )
}

const TabsView = createComponentImplementation(A2uiTabs, ({ props, buildChild }) => (
  <TabsViewImpl
    tabs={Array.isArray(props.tabs) ? props.tabs as { title?: unknown; child: string }[] : []}
    buildChild={buildChild}
  />
))

// ---------------------------------------------------------------------------
// Read-only display components shared with Slice 2
// ---------------------------------------------------------------------------

const BadgeApi = {
  name: 'Badge',
  schema: z.object({
    text: z.string(),
    variant: z.enum(['info', 'success', 'warning', 'danger', 'neutral']).optional(),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

const BADGE_CLASS: Record<string, string> = {
  success: css.badgeSuccess as string,
  warning: css.badgeWarning as string,
  danger: css.badgeDanger as string,
}

const BadgeView = createComponentImplementation(BadgeApi, ({ props }) => (
  <span className={[css.badge, BADGE_CLASS[props.variant ?? 'neutral']].filter(Boolean).join(' ')}>
    {props.text}
  </span>
))

const MetricApi = {
  name: 'Metric',
  schema: z.object({
    label: z.string(),
    value: z.string(),
    delta: z.string().optional(),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

const MetricView = createComponentImplementation(MetricApi, ({ props }) => (
  <div className={css.metric}>
    <div className={css.metricLabel}>{props.label}</div>
    <div className={css.metricValue}>{props.value}</div>
    {props.delta ? <div className={css.metricDelta}>{props.delta}</div> : null}
  </div>
))

const DataTableApi = {
  name: 'DataTable',
  schema: z.object({
    columns: z.array(z.string()).min(1),
    rows: z.array(z.array(z.string())),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

const DataTableView = createComponentImplementation(DataTableApi, ({ props }) => (
  <div className={css.tableWrap}>
    <table className={css.table}>
      <thead>
        <tr>
          {props.columns.map((column, index) => <th key={`${index}:${column}`} scope="col">{column}</th>)}
        </tr>
      </thead>
      <tbody>
        {props.rows.map((row, rowIndex) => (
          <tr key={rowIndex}>
            {props.columns.map((column, cellIndex) => (
              <td key={`${cellIndex}:${column}`}>{row[cellIndex] ?? ''}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
))

const DiffSummaryApi = {
  name: 'DiffSummary',
  schema: z.object({
    filesChanged: z.number().optional(),
    added: z.number().optional(),
    removed: z.number().optional(),
    files: z.array(z.string()).optional(),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

const DiffSummaryView = createComponentImplementation(DiffSummaryApi, ({ props }) => (
  <div className={css.diff}>
    <div className={css.diffStats}>
      {typeof props.filesChanged === 'number' ? <span>{props.filesChanged}</span> : null}
      {typeof props.added === 'number' ? <span className={css.diffAdded}>{`+${props.added}`}</span> : null}
      {typeof props.removed === 'number' ? <span className={css.diffRemoved}>{`-${props.removed}`}</span> : null}
    </div>
    {props.files && props.files.length > 0
      ? <ul className={css.diffFiles}>{props.files.map(file => <li key={file}>{file}</li>)}</ul>
      : null}
  </div>
))

const AcEvidenceStatus = z.enum(['passed', 'failed', 'partial', 'pending'])

const AcEvidenceReportApi = {
  name: 'AcEvidenceReport',
  schema: z.object({
    title: z.string().optional(),
    items: z.array(z.object({
      id: z.string(),
      status: AcEvidenceStatus,
      command: z.string().optional(),
      output: z.string().optional(),
      artifact: z.string().optional(),
    })).min(1),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

const AC_STATUS_CLASS: Record<string, string> = {
  passed: css.badgeSuccess as string,
  failed: css.badgeDanger as string,
  partial: css.badgeWarning as string,
}

const AcEvidenceReportView = createComponentImplementation(AcEvidenceReportApi, ({ props }) => (
  <div className={css.tableWrap}>
    <table className={css.table}>
      {props.title ? <caption className={css.caption}>{props.title}</caption> : null}
      <tbody>
        {props.items.map(item => (
          <tr key={item.id}>
            <td className={css.mono}>{item.id}</td>
            <td>
              <span className={[css.badge, AC_STATUS_CLASS[item.status]].filter(Boolean).join(' ')}>{item.status}</span>
            </td>
            <td>
              {item.command ? <div className={css.mono}>{item.command}</div> : null}
              {item.output ? <div className={css.caption}>{item.output}</div> : null}
              {item.artifact ? <div className={css.caption}>{item.artifact}</div> : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
))

// ---------------------------------------------------------------------------
// Interactive controls. Action props resolve to callable dispatchers through
// the generic binder; dynamic string/boolean props receive `set<Prop>` setters.
// ---------------------------------------------------------------------------

const ButtonApi = {
  name: 'Button',
  schema: z.object({
    label: DynamicStringSchema,
    action: ActionSchema,
    variant: z.enum(['default', 'primary']).optional(),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

type ResolvedAction = (() => Promise<void> | void) | undefined

function invokeAction(action: unknown): void {
  const callable = action as ResolvedAction
  if (typeof callable === 'function') void Promise.resolve(callable()).catch(() => undefined)
}

const ButtonView = createComponentImplementation(ButtonApi, ({ props }) => (
  <button
    type="button"
    className={props.variant === 'primary' ? `${css.button} ${css.buttonPrimary}` : css.button}
    onClick={() => { invokeAction(props.action) }}
  >
    {textValue(props.label)}
  </button>
))

const TextFieldApi = {
  name: 'TextField',
  schema: z.object({
    label: DynamicStringSchema.optional(),
    value: DynamicStringSchema,
    placeholder: DynamicStringSchema.optional(),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

/* jscpd:ignore-start -- TextField/Select/Checkbox share the literal-fallback control pattern */
const TextFieldView = createComponentImplementation(TextFieldApi, ({ props, accessibilityRef }) => {
  const sv = (props as { setValue?: unknown }).setValue
  const bound = typeof sv === 'function' && (sv as (...args: unknown[]) => unknown).length > 0
  const [localValue, setLocalValue] = useState(() => textValue(props.value))
  return (
    <label className={css.field}>
      {props.label ? <span className={css.fieldLabel}>{textValue(props.label)}</span> : null}
      <input
        ref={accessibilityRef}
        type="text"
        className={css.input}
        value={bound ? textValue(props.value) : localValue}
        placeholder={textValue(props.placeholder)}
        onChange={(event) => {
          const next = event.target.value
          if (bound) (props as { setValue?: (value: string) => void }).setValue?.(next)
          else setLocalValue(next)
        }}
      />
    </label>
  )
})
/* jscpd:ignore-end */

const CheckboxApi = {
  name: 'Checkbox',
  schema: z.object({
    label: DynamicStringSchema.optional(),
    value: DynamicBooleanSchema,
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

const CheckboxView = createComponentImplementation(CheckboxApi, ({ props, accessibilityRef }) => {
  const sv = (props as { setValue?: unknown }).setValue
  const bound = typeof sv === 'function' && (sv as (...args: unknown[]) => unknown).length > 0
  const [localChecked, setLocalChecked] = useState(() => props.value === true)
  return (
    <label className={css.checkboxLabel}>
      <input
        ref={accessibilityRef}
        type="checkbox"
        checked={bound ? props.value === true : localChecked}
        onChange={(event) => {
          const next = event.target.checked
          if (bound) (props as { setValue?: (value: boolean) => void }).setValue?.(next)
          else setLocalChecked(next)
        }}
      />
      {props.label ? <span>{textValue(props.label)}</span> : null}
    </label>
  )
})

const SelectOption = z.union([
  z.string(),
  z.object({ label: z.string(), value: z.string() }).strict(),
])

const SelectApi = {
  name: 'Select',
  schema: z.object({
    label: DynamicStringSchema.optional(),
    value: DynamicStringSchema,
    options: z.array(SelectOption).min(1),
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

/* jscpd:ignore-start -- Select mirrors TextField's literal-fallback control pattern */
const SelectView = createComponentImplementation(SelectApi, ({ props, accessibilityRef }) => {
  const sv = (props as { setValue?: unknown }).setValue
  const bound = typeof sv === 'function' && (sv as (...args: unknown[]) => unknown).length > 0
  const [localValue, setLocalValue] = useState(() => textValue(props.value))
  return (
    <label className={css.field}>
      {props.label ? <span className={css.fieldLabel}>{textValue(props.label)}</span> : null}
      <select
        ref={accessibilityRef}
        className={css.input}
        value={bound ? textValue(props.value) : localValue}
        onChange={(event) => {
          const next = event.target.value
          if (bound) (props as { setValue?: (value: string) => void }).setValue?.(next)
          else setLocalValue(next)
        }}
      >
        {props.options.map((option) => {
          const value = typeof option === 'string' ? option : option.value
          const label = typeof option === 'string' ? option : option.label
          return <option key={value} value={value}>{label}</option>
        })}
      </select>
    </label>
  )
})
/* jscpd:ignore-end */

const FormApi = {
  name: 'Form',
  schema: z.object({
    child: ChildSchema,
    submitLabel: DynamicStringSchema,
    action: ActionSchema,
    weight: z.number().optional(),
  }).strict(),
} satisfies ComponentApi

const FormView = createComponentImplementation(FormApi, ({ props, buildChild }) => (
  <form
    className={css.form}
    onSubmit={(event) => {
      event.preventDefault()
      invokeAction(props.action)
    }}
  >
    {buildChild(props.child)}
    <div className={css.formActions}>
      <button type="submit" className={`${css.button} ${css.buttonPrimary}`}>
        {textValue(props.submitLabel)}
      </button>
    </div>
  </form>
))

// ---------------------------------------------------------------------------
// Trusted catalog
// ---------------------------------------------------------------------------

/** Closed v1.0 catalog: upstream layout primitives + Slice 2 displays + interactive controls. */
export const trustedA2uiCatalog = new Catalog<ReactCatalogComponent>(
  TRUSTED_A2UI_CATALOG_ID,
  '1.0',
  [
    ColumnView,
    RowView,
    CardView,
    TextView,
    DividerView,
    TabsView,
    BadgeView,
    MetricView,
    DataTableView,
    DiffSummaryView,
    AcEvidenceReportView,
    ButtonView,
    TextFieldView,
    CheckboxView,
    SelectView,
    FormView,
  ],
  [],
)
