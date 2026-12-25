/** English A2UI fence, tool-row and steering copy. */
export const en = {
  'fence.title': 'A2UI surface',
  'tool.title': 'A2UI surface',
  'tool.preparing': 'Preparing a surface',
  'tool.running': 'Rendering surface',
  'tool.invalid': 'Invalid A2UI payload',
  'tool.rendered': 'Surface rendered',
  'steer.steered': 'Action sent to the agent',
  'steer.queued': 'Action queued for the next turn',
  'steer.failed': 'Could not send the action',
}

/** Keys shared by every dictionary. */
export type A2uiLocaleKey = keyof typeof en

/** Chinese A2UI copy. */
export const zh: Record<A2uiLocaleKey, string> = {
  'fence.title': 'A2UI 界面',
  'tool.title': 'A2UI 界面',
  'tool.preparing': '正在准备界面',
  'tool.running': '正在渲染界面',
  'tool.invalid': 'A2UI 数据无效',
  'tool.rendered': '界面已渲染',
  'steer.steered': '操作已发送给智能体',
  'steer.queued': '操作已排队，将在下一轮处理',
  'steer.failed': '无法发送操作',
}

/** Japanese A2UI copy. */
export const ja: Record<A2uiLocaleKey, string> = {
  'fence.title': 'A2UI サーフェス',
  'tool.title': 'A2UI サーフェス',
  'tool.preparing': 'サーフェスを準備中',
  'tool.running': 'サーフェスを描画中',
  'tool.invalid': 'A2UI ペイロードが無効です',
  'tool.rendered': 'サーフェスを描画しました',
  'steer.steered': '操作をエージェントに送信しました',
  'steer.queued': '操作を次のターンにキューイングしました',
  'steer.failed': '操作を送信できませんでした',
}

/** Spanish A2UI copy. */
export const es: Record<A2uiLocaleKey, string> = {
  'fence.title': 'Superficie A2UI',
  'tool.title': 'Superficie A2UI',
  'tool.preparing': 'Preparando una superficie',
  'tool.running': 'Renderizando la superficie',
  'tool.invalid': 'Carga A2UI no válida',
  'tool.rendered': 'Superficie renderizada',
  'steer.steered': 'Acción enviada al agente',
  'steer.queued': 'Acción en cola para el siguiente turno',
  'steer.failed': 'No se pudo enviar la acción',
}

/** French A2UI copy. */
export const fr: Record<A2uiLocaleKey, string> = {
  'fence.title': 'Surface A2UI',
  'tool.title': 'Surface A2UI',
  'tool.preparing': 'Préparation d’une surface',
  'tool.running': 'Rendu de la surface',
  'tool.invalid': 'Charge utile A2UI invalide',
  'tool.rendered': 'Surface rendue',
  'steer.steered': 'Action envoyée à l’agent',
  'steer.queued': 'Action mise en file pour le tour suivant',
  'steer.failed': 'Impossible d’envoyer l’action',
}

/** German A2UI copy. */
export const de: Record<A2uiLocaleKey, string> = {
  'fence.title': 'A2UI-Oberfläche',
  'tool.title': 'A2UI-Oberfläche',
  'tool.preparing': 'Oberfläche wird vorbereitet',
  'tool.running': 'Oberfläche wird gerendert',
  'tool.invalid': 'Ungültige A2UI-Nutzlast',
  'tool.rendered': 'Oberfläche gerendert',
  'steer.steered': 'Aktion an den Agenten gesendet',
  'steer.queued': 'Aktion für die nächste Runde eingereiht',
  'steer.failed': 'Aktion konnte nicht gesendet werden',
}

/** Portuguese A2UI copy. */
export const pt: Record<A2uiLocaleKey, string> = {
  'fence.title': 'Superfície A2UI',
  'tool.title': 'Superfície A2UI',
  'tool.preparing': 'Preparando uma superfície',
  'tool.running': 'Renderizando a superfície',
  'tool.invalid': 'Carga A2UI inválida',
  'tool.rendered': 'Superfície renderizada',
  'steer.steered': 'Ação enviada ao agente',
  'steer.queued': 'Ação na fila para o próximo turno',
  'steer.failed': 'Não foi possível enviar a ação',
}

/** Russian A2UI copy. */
export const ru: Record<A2uiLocaleKey, string> = {
  'fence.title': 'Поверхность A2UI',
  'tool.title': 'Поверхность A2UI',
  'tool.preparing': 'Подготовка поверхности',
  'tool.running': 'Отрисовка поверхности',
  'tool.invalid': 'Недопустимые данные A2UI',
  'tool.rendered': 'Поверхность отрисована',
  'steer.steered': 'Действие отправлено агенту',
  'steer.queued': 'Действие поставлено в очередь на следующий ход',
  'steer.failed': 'Не удалось отправить действие',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The A2UI envelope, tool-row and steering copy. */
    a2ui: A2uiLocaleKey
  }
}
