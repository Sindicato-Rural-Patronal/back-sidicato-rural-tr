// Conferência do PDF público enviado pelo painel (decisão 012, A4). Quem decide
// se é PDF é a assinatura do arquivo, não o tipo que o navegador declara nem a
// extensão: uma imagem renomeada para .pdf é recusada.

/** Teto de um PDF público (o estatuto do antigo tem 5,6 MB). */
export const PUBLIC_PDF_MAX_BYTES = 10 * 1024 * 1024;

export const PDF_UPLOAD_MESSAGES = {
    empty: 'Arquivo vazio.',
    tooBig: 'O PDF pode ter até 10 MB. Reduza o arquivo e envie de novo.',
    notPdf: 'O arquivo não é um PDF. Envie o documento em PDF.',
    truncated: 'O PDF parece incompleto. Baixe o arquivo de novo e envie outra vez.',
} as const;

const HEAD_BYTES = 1024;
const TAIL_BYTES = 2048;

/**
 * `null` quando o arquivo é um PDF inteiro; senão a mensagem do 400.
 * Confere, nesta ordem: vazio, tamanho, `%PDF-` no primeiro 1 KB e `%%EOF`
 * nos últimos 2 KB (arquivo cortado no meio do envio ou do download).
 */
export function validatePdfUpload(data: Buffer, maxBytes = PUBLIC_PDF_MAX_BYTES): string | null {
    if (data.length === 0) return PDF_UPLOAD_MESSAGES.empty;
    if (data.length > maxBytes) return PDF_UPLOAD_MESSAGES.tooBig;
    if (!data.subarray(0, HEAD_BYTES).includes('%PDF-', 0, 'latin1')) return PDF_UPLOAD_MESSAGES.notPdf;
    if (!data.subarray(Math.max(0, data.length - TAIL_BYTES)).includes('%%EOF', 0, 'latin1')) {
        return PDF_UPLOAD_MESSAGES.truncated;
    }
    return null;
}
