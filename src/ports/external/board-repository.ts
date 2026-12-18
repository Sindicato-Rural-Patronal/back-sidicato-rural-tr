// Diretoria no site (decisão 009): as gestões (mandatos) e os membros de cada uma.
// Toda leitura deixa de fora o que foi excluído: a gestão, o membro e o membro
// cuja pessoa foi excluída.

export type BoardTermRow = {
    id: string;
    name: string;
    /** data pura (T00:00:00.000Z) */
    startDate: Date;
    /** data pura (T00:00:00.000Z) */
    endDate: Date;
    isPublished: boolean;
    createdAt: Date;
    updatedAt: Date;
};

export type BoardMemberRow = {
    id: string;
    termId: string;
    userDataId: string;
    section: string;
    position: string | null;
    isSubstitute: boolean;
    showPhoto: boolean;
    order: number;
    createdAt: Date;
    person: {
        id: string;
        name: string;
        avatar: string | null;
    };
};

export type BoardTermWithMembers = BoardTermRow & { members: BoardMemberRow[] };

export type BoardTermInput = {
    name: string;
    startDate: Date;
    endDate: Date;
    isPublished: boolean;
};

export type BoardMemberInput = {
    termId: string;
    userDataId: string;
    section: string;
    position: string | null;
    isSubstitute: boolean;
    showPhoto: boolean;
    order: number;
};

export type BoardMemberChanges = Partial<Pick<BoardMemberInput, 'section' | 'position' | 'isSubstitute' | 'showPhoto' | 'order'>>;

/** A gravação esbarrou no índice parcial "mesma pessoa no mesmo grupo da gestão" (dois pedidos ao mesmo tempo). */
export const DUPLICATE_MEMBER = 'DUPLICATE_MEMBER' as const;

export interface BoardRepository {
    /** Gestões não excluídas, sem os membros (a regra da gestão atual só precisa delas). */
    listTerms(): Promise<BoardTermRow[]>;
    /** Gestões não excluídas, cada uma com os membros ativos pela `order`. */
    listTermsWithMembers(): Promise<BoardTermWithMembers[]>;
    /** A gestão, se existe e não foi excluída. */
    findTerm(id: string): Promise<BoardTermRow | null>;
    /** Membros ativos da gestão (pessoa não excluída), pela `order` e, no empate, o mais antigo. */
    listMembers(termId: string): Promise<BoardMemberRow[]>;
    createTerm(data: BoardTermInput): Promise<BoardTermRow>;
    /** null = a gestão não existe ou foi excluída. */
    updateTerm(id: string, data: Partial<BoardTermInput>): Promise<BoardTermRow | null>;
    /** Exclui a gestão e os membros dela, numa transação. false = não existia ou já excluída. */
    softDeleteTerm(id: string): Promise<boolean>;

    /** O membro ativo desta gestão (pessoa não excluída); de outra gestão → null. */
    findMember(termId: string, memberId: string): Promise<BoardMemberRow | null>;
    /** A pessoa já está ativa neste grupo da gestão (fora `exceptMemberId`)? */
    hasMemberInSection(termId: string, section: string, userDataId: string, exceptMemberId?: string): Promise<boolean>;
    /** Membros ativos da gestão. */
    countMembers(termId: string): Promise<number>;
    /** A `order` de quem entra no fim: a maior dos ativos + 1 (0 sem nenhum). */
    nextOrder(termId: string): Promise<number>;
    createMember(data: BoardMemberInput): Promise<BoardMemberRow | typeof DUPLICATE_MEMBER>;
    /** null = o membro não existe mais (excluído no meio). */
    updateMember(id: string, data: BoardMemberChanges): Promise<BoardMemberRow | typeof DUPLICATE_MEMBER | null>;
    /** false = não existia ou já excluído. */
    softDeleteMember(id: string): Promise<boolean>;
    /** `order` = a posição de cada id na lista, numa transação. */
    reorderMembers(termId: string, ids: string[]): Promise<void>;
}
