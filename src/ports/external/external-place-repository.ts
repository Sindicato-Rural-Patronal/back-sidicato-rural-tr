// Locais externos dos cursos (decisão 008, item 3): sítio, fazenda, escola.
// Um lugar por nome (sem acento nem maiúscula, índice parcial
// ExternalPlace_nameSearch_active_key); a descrição é uma só por lugar.

/** Sugestão do formulário do curso (GET /admin/external-places). */
export type ExternalPlaceSuggestion = {
    id: string;
    name: string;
    description: string | null;
    /** Cursos não excluídos com horário ativo no lugar. */
    courseCount: number;
    /** Maior início de horário ativo no lugar (hora de parede). */
    lastUsedAt: Date;
};

export type ExternalPlaceRef = {
    id: string;
    name: string;
    description: string | null;
    /** true = acabou de ser criado por este pedido. */
    created: boolean;
};

export interface ExternalPlaceRepository {
    /**
     * Lugares com pelo menos um horário ativo de curso não excluído, do uso
     * mais recente para o mais antigo. `search` compara sem acento nem
     * maiúscula com o nome; vazio = os mais recentes.
     */
    suggestions(search: string | undefined, limit: number): Promise<ExternalPlaceSuggestion[]>;
    /**
     * O lugar ativo com o mesmo nome (`nameSearch`); não achou, cria com a
     * descrição dada. Dois pedidos criando o mesmo nome ao mesmo tempo: o
     * segundo leva o P2002 do índice único e procura de novo. Não muda o nome
     * nem a descrição de quem já existe (a descrição muda na gravação do curso).
     */
    findOrCreate(name: string, description: string | null): Promise<ExternalPlaceRef>;
}
