/**
 * Attachment: what the model sees of a user's files.
 *
 * Web's equivalent is `enrich-input-for-llm` plus the upload policy: images
 * become `image_url` parts a vision model can look at, everything else becomes a
 * line naming its local path. The TUI keeps the same words and fields (its prompt
 * was tuned against them); the store itself (`local/attachments.ts`) stays in the
 * kernel because the host and the feed both read it by id.
 *
 * WHY IT IS A PLUGIN
 *
 * Inlining images is a choice with a cost — a turn with ten screenshots can blow
 * a small context window — and it is the one input transformation a user may want
 * to switch off without losing the attachment chips in their transcript. As a
 * mechanism it owns the `inputEnrich` seam: ON builds `content`; OFF leaves it
 * undefined, and the runner then sends the typed text only.
 *
 * WHAT OFF MEANS, EXACTLY
 *
 * The user block still records the attachment names (the UI has to show what was
 * attached), but nothing is inlined and no path block is appended. That is a real
 * consequence, not a cosmetic one — which is what makes the switch honest.
 */
import type { BundledPlugin } from '../../plugin/bundled.js'
import type { InputEnrich } from '../../agent/pipelines.js'
import { buildUserContent } from './user-content.js'

export const ATTACHMENT_MODULE_ID = 'attachment'

export const attachmentPlugin: BundledPlugin = {
  name: ATTACHMENT_MODULE_ID,
  summary: '用户附件注入（图片内联 / 其它文件给本地路径），走 inputEnrich',
  factory(api) {
    api.modules.declare({
      id: ATTACHMENT_MODULE_ID,
      summary:
        '附件注入：图片按 image_url 内联，其它文件给本地路径与读取提示（inputEnrich）。关掉后模型只收到用户输入的文字，不内联图片也不附路径块。',
      owns: { pipelines: ['inputEnrich'] },
    })

    const inserted = api.modules.insertStage('inputEnrich', {
      id: ATTACHMENT_MODULE_ID,
      stage: async (
        input: InputEnrich,
        next: (i: InputEnrich) => InputEnrich | Promise<InputEnrich>,
      ) => {
        if (!api.modules.isEnabled(ATTACHMENT_MODULE_ID)) return next(input)
        if (!input.attachments?.length) return next(input)
        const content = await buildUserContent(input.prompt, input.attachments)
        const after = await next({ ...input, content })
        // A later stage that rebuilt the input must not drop the content this one
        // produced; only an explicit replacement wins.
        return after.content === undefined ? { ...after, content } : after
      },
    })
    if (!inserted.ok) {
      throw new Error(`attachment inputEnrich could not be installed: ${inserted.reason}`)
    }
  },
}
