// LSP Diagnostic 形态（file/line/col/severity/message/source），供 tree-sitter / luaparse 使用。
// 行号列号从 1 起。

export type DiagnosticSeverity = 'error' | 'warning' | 'note'

export interface SyntaxDiagnostic {
  file: string
  line: number
  column: number
  severity: DiagnosticSeverity
  message: string
  source: string
  code?: string
  /** parser = 项目内 tree-sitter/luaparse；lsp = 语言服务器；compiler = 本机编译器兜底 */
  backend?: 'parser' | 'lsp' | 'compiler'
}

export function hasErrorDiagnostic(diags: SyntaxDiagnostic[]): boolean {
  return diags.some((d) => d.severity === 'error')
}
