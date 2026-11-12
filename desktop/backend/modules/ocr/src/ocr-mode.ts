/**
 * 产品默认：运行时关闭 OCR，用户附件与 read_image 走当前聊天模型原生 image_url。
 * OCR 实现（enrich / runReadImageOcr / 网关）全部保留，改此开关即可恢复。
 * 单测（VITEST）不强制关闭，以便覆盖 OCR 路径。
 */
export const FORCE_OCR_OFF = process.env.VITEST === 'true' ? false : true
