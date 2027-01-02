import { memo, useCallback, useEffect, useMemo, useRef } from 'react'
import { extractMarkdownPlainText, useLiveAnnouncer } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatNodeViewProps, PresentationInjected, TurnTailOwnerProps } from '../contract/slots.ts'
import type { AssistantBlock } from '../contract/snapshot.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'

const MAX_ANNOUNCEMENT_CHARS = 240

function summarizeAssistantReply(blocks: readonly AssistantBlock[]): string {
  const markdown = blocks
    .filter((block): block is Extract<AssistantBlock, { kind: 'text' }> => block.kind === 'text')
    .map(block => block.text)
    .join('\n\n')
  if (markdown.trim() === '') return ''
  const plain = extractMarkdownPlainText(markdown, { mode: 'first-paragraph' }).replace(/\s+/gu, ' ').trim()
  if (plain.length <= MAX_ANNOUNCEMENT_CHARS) return plain
  return `${plain.slice(0, MAX_ANNOUNCEMENT_CHARS - 1).trimEnd()}…`
}

type AssistantNodeViewProps = ChatNodeViewProps<'assistant-step'> & InjectFace<PresentationInjected>
  & PropsRenderSlots<'conversation.chat.reasoning.body' | 'conversation.chat.message.images'>

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, groupPart, useDisclosure, useGroupAction, useTurnData, turnProcess, openFile, loadImage, fileMentions,
  usePresentation, renderSlot, t,
}: AssistantNodeViewProps) {
  const data = node.data
  const { announce } = useLiveAnnouncer()
  const wasStreaming = useRef(data.status === 'running')
  useEffect(() => {
    const isStreaming = data.status === 'running'
    if (wasStreaming.current && !isStreaming && data.status === 'settled' && groupPart !== 'reasoning') {
      const summary = summarizeAssistantReply(data.blocks)
      announce(
        summary === '' ? t('chat.assistantReplied') : t('chat.assistantReply', { summary }),
        'polite',
      )
    }
    wasStreaming.current = isStreaming
  }, [announce, data.blocks, data.status, groupPart, t])
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions(owner),
    [fileMentions, owner],
  )
  const reasoningHidden = turnProcess !== undefined
    && turnProcess.foldable
    && turnProcess.spec.answerStep === data.step
    && turnProcess.spec.inlineReasoning
    && !turnProcess.open
  const revealProcess = useCallback(() => { turnProcess?.setOpen(true) }, [turnProcess])
  return (
    <AssistantMarkdown
      blocks={data.blocks}
      groupPart={groupPart}
      useDisclosure={useDisclosure}
      streaming={data.status === 'running'}
      interrupted={data.status === 'interrupted'}
      loadImage={loadImage}
      reasoningHidden={reasoningHidden}
      useGroupAction={useGroupAction}
      usePresentation={usePresentation}
      renderSlot={renderSlot}
      revealProcess={revealProcess}
      mentions={mentions}
      t={t}
    />
  )
})
