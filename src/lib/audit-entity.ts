// Deriva um rótulo de entidade a partir do caminho da requisição, para a
// trilha de auditoria. Ordem importa (rotas mais específicas primeiro).
// O painel lista esses mesmos nomes no filtro "Tipo" (front: auditoria/index.tsx).
export function deriveAuditEntity(path: string): string {
    const p = path.toLowerCase().split('?')[0];
    if (p.startsWith('/auth/')) return 'Login';
    // Primeiro: o conjunto vai no caminho (/admin/report-templates/registrations/…)
    // e cairia em Inscrição, Empresa, Curso…
    // Nos Lançamentos, o modelo da equipe é a visão da lista (decisão 007).
    if (p.startsWith('/admin/report-templates/finance-transactions')) return 'Visão da lista';
    if (p.startsWith('/admin/report-templates/')) return 'Modelo de relatório';
    // Documentos do site (decisão 012).
    if (p.startsWith('/admin/public-documents')) return 'Documento do site';
    // Diretoria no site (decisão 009): gestões e membros.
    if (p.includes('/board-terms')) return 'Diretoria';
    if (p.includes('/finance/categories')) return 'Categoria financeira';
    if (p.includes('/finance/accounts')) return 'Caixa';
    if (p.includes('/finance/transfers')) return 'Transferência';
    if (p.includes('/finance/closings')) return 'Fechamento de caixa';
    // Antes de /transactions: anexar comprovante é POST /transactions/:id/attachments.
    if (p.includes('/attachments')) return 'Comprovante';
    if (p.includes('/finance/transactions')) return 'Lançamento';
    // Antes de /properties: endereço/vínculo de empresa aparece como Empresa.
    if (p.includes('/companies') || p.includes('/partners/reorder')) return 'Empresa';
    if (p.includes('/market-quotes')) return 'Cotação';
    if (p.includes('/convenios')) return 'Convênio';
    if (p.includes('/galleries')) return 'Galeria';
    if (p.includes('/public-contacts')) return 'Contato público';
    if (p.includes('/audit-settings')) return 'Auditoria';
    if (p.includes('/site-settings')) return 'Configurações do site';
    if (p.includes('/invites')) return 'Convite';
    if (p.includes('/unimed')) return 'Beneficiário Unimed';
    // Antes de /rooms: "/room-bookings" é a reserva (evento/reunião), não a sala.
    if (p.includes('/room-bookings')) return 'Reserva de sala';
    if (p.includes('/rooms')) return 'Sala';
    if (p.includes('/rule')) return 'Regra';
    if (p.includes('/instructor')) return 'Instrutor';
    if (p.includes('/news')) return 'Notícia';
    // "/banners" (plural): a capa do curso é /courses/:id/banner e fica em Curso.
    if (p.includes('/banners')) return 'Banner';
    if (p.includes('/messages') || p.includes('/contact')) return 'Mensagem';
    // Antes de /course: inscrições também vivem em /admin/courses/:id/registrations.
    if (p.includes('/register') || p.includes('/registrations')) return 'Inscrição';
    if (p.includes('/properties')) return 'Propriedade';
    if (p.includes('/relations')) return 'Relação';
    // Antes da regra de administrador: juntar cadastros é ação sobre pessoas.
    if (p === '/admin/users/merge') return 'Usuário';
    // Conta de acesso ao painel: /admin/me, /admin/users e /admin/users/:id (sem sub-rota).
    if (/^\/admin\/me(\/|$)/.test(p) || /^\/admin\/users(\/[^/]+)?$/.test(p)) return 'Administrador';
    if (p.includes('/users')) return 'Usuário';
    if (p.includes('/course')) return 'Curso';
    if (p.includes('/address') || p.includes('/cep')) return 'Endereço';
    return 'Outro';
}

/** Rotas que não entram na trilha como mutação comum. */
export function skipAudit(path: string): boolean {
    // O login tem registro próprio (loginAuditMethod); renovar a sessão não é ação.
    if (path === LOGIN_PATH || path === '/auth/refresh') return true;
    if (path.startsWith('/invites/')) return true; // não persistir o token de convite
    if (path.startsWith('/admin/export/')) return true; // a exportação registra a própria linha ("Exportou")
    if (path === '/admin/notifications/read') return true; // marcar o sino como lido não é ação sobre dados
    if (path === '/users/lookup-cpf') return true; // consulta pública, não grava nada (é POST só para o CPF sair da URL)
    return false;
}

export const LOGIN_PATH = '/auth/login';

export type LoginAuditMethod = 'LOGIN' | 'LOGIN_FAILED' | 'LOGIN_BLOCKED';

/** Tentativa de login pelo status da resposta: entrou, senha/usuário errado ou bloqueado pelo limite. Outros → não registra. */
export function loginAuditMethod(statusCode: number): LoginAuditMethod | null {
    if (statusCode >= 200 && statusCode < 300) return 'LOGIN';
    if (statusCode === 401) return 'LOGIN_FAILED';
    if (statusCode === 429) return 'LOGIN_BLOCKED';
    return null;
}
