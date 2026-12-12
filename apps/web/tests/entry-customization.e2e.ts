/** The sidebar hides its New-session row and More-menu footer rows in the real Web profile and Loader. */
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { launchWebScaffold, watchConsole, type WebScaffold, type WebConsoleTripwire } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

describe('sidebar rail hiding', () => {
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  let page: Page
  let tripwire: WebConsoleTripwire

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    })
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  })

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  it('hides the New-session row and the sidebar More footer rows across reload', async () => {
    onTestFailed(() => saveFailureShot(page, 'entry-customization'))
    const nav = page.getByRole('navigation', { name: 'Global panels' })
    // The New-session row paints nothing: no visible row button remains in
    // the sidebar. (The row lives above the panel-list nav, so scope to the
    // whole sidebar; :visible excludes the mounted-but-hidden content.)
    const sidebar = page.locator('[data-slot="sidebar"]')
    expect(await sidebar.locator('button[class*="newSession"]:visible').count()).toBe(0)
    const tasks = nav.getByRole('button', { name: 'Automation tasks', exact: true })
    const more = nav.getByRole('button', { name: 'More', exact: true })
    await tasks.waitFor()
    await tasks.click()
    await page.getByRole('heading', { name: 'Automation tasks', exact: true }).waitFor()
    for (const reload of [false, true]) {
      if (reload) {
        await page.reload({ waitUntil: 'load' })
        expect(await sidebar.locator('button[class*="newSession"]:visible').count()).toBe(0)
        await tasks.click()
        await page.getByRole('heading', { name: 'Automation tasks', exact: true }).waitFor()
      }
      await tasks.waitFor()
      await more.click()
      const menu = page.getByRole('menu')
      await menu.waitFor()
      expect(await menu.getByRole('menuitem', { name: 'Browse other plugins', exact: true }).count()).toBe(0)
      expect(await menu.getByRole('menuitem', { name: 'Create your plugin', exact: true }).count()).toBe(0)
      expect(await tasks.getAttribute('aria-current')).toBe('page')
      await page.keyboard.press('Escape')
    }
    expect(tripwire.pageErrors).toEqual([])
    expect(tripwire.warnings).toEqual([])
  })
})
