import type { UserListFilters } from './user-data-repository.js';
import type { CompanyListFilters } from './company-repository.js';
import type { CourseListFilters } from './course-repository.js';
import type { UserAdminListFilters } from './user-admin-repository.js';
import type { ContactMessageFilters } from './contact-message-repository.js';
import type { RoomBookingFilters, RoomBookingItem } from './room-booking-repository.js';
import type { FinanceTransactionFilters, FinanceTransactionWithCategory } from './finance-repository.js';

// Exportação de dados do painel. Cada método aceita os filtros da listagem
// correspondente OU uma lista de ids (seleção / um registro só). Sem paginação.

/** Filtros da trilha de auditoria (mesmos da tela Auditoria). */
export type AuditLogFilters = {
    action?: 'create' | 'edit' | 'delete' | 'export' | 'login' | 'login_failed';
    entity?: string;
    actorId?: string;
    /** IP exato. */
    ip?: string;
    from?: string;
    to?: string;
    q?: string;
};

/** Quando `ids` vem preenchido, os filtros são ignorados. */
export type ExportSelection = { ids?: string[] };

/** No máximo `take` linhas (o montador pede o limite + 1 para saber se passou). */
export type ExportTake = { take?: number };

export type ExportAddress = {
    type: string;
    street: string | null;
    number: string | null;
    complement: string | null;
    neighborhood: string | null;
    localityName: string | null;
    road: string | null;
    km: string | null;
    lot: string | null;
    section: string | null;
    city: string | null;
    state: string | null;
    zipCode: string | null;
    notes: string | null;
};

export type ExportProperty = {
    id: string;
    name: string;
    registration: string | null;
    address: ExportAddress | null;
};

export type PersonExportRow = {
    id: string;
    name: string;
    nickname: string | null;
    cpf: string | null;
    rg: string | null;
    rgIssuer: string | null;
    rgIssuedAt: Date | null;
    birthDate: Date | null;
    gender: string | null;
    maritalStatus: string | null;
    nationality: string | null;
    birthPlace: string | null;
    ethnicity: string | null;
    educationLevel: string | null;
    specialNeeds: boolean;
    driverLicense: string | null;
    driverLicenseCategory: string | null;
    email: string | null;
    phone: string;
    phone2: string | null;
    phone3: string | null;
    memberType: string | null;
    memberClassification: string | null;
    functionalCategory: string | null;
    familyIncome: string | null;
    cadPro: string[];
    memberStatus: string | null;
    memberSince: Date | null;
    membershipValidUntil: Date | null;
    memberNotesNumber: string | null;
    memberNotes: string | null;
    boardMember: boolean;
    boardPosition: string | null;
    primaryPropertyId: string | null;
    createdAt: Date;
    updatedAt: Date;
    properties: ExportProperty[];
    /** Vínculos com empresas ativas, pelo nome da empresa. */
    companyMemberships: {
 title: string;
company: {
 name: string;
tradeName: string | null;
isPartner: boolean 
} 
}[];
    relations: {
 label: string | null;
target: { name: string } 
}[];
    userAdmin: {
 username: string;
isDeleted: boolean 
} | null;
    userInstructor: { id: string } | null;
    unimed: {
 plano: string | null;
isDeleted: boolean 
} | null;
    publicContact: { title: string | null } | null;
    _count: { courseUserRegistration: number };
};

export type CompanyExportRow = {
    id: string;
    name: string;
    tradeName: string | null;
    cnpj: string | null;
    stateRegistration: string | null;
    type: string;
    email: string | null;
    phone: string | null;
    phone2: string | null;
    phone3: string | null;
    website: string | null;
    notes: string | null;
    isPartner: boolean;
    partnerUrl: string | null;
    createdAt: Date;
    updatedAt: Date;
    address: ExportAddress | null;
    members: {
 title: string;
userData: {
 name: string;
cpf: string | null 
} 
}[];
    properties: ExportProperty[];
};

export type PropertyExportRow = ExportProperty & {
    createdAt: Date;
    /** O dono: uma pessoa ou uma empresa (o outro é null). */
    userDataId: string | null;
    companyId: string | null;
    userData: {
 name: string;
cpf: string | null;
primaryPropertyId: string | null 
} | null;
    company: {
 name: string;
tradeName: string | null;
cnpj: string | null;
primaryPropertyId: string | null 
} | null;
};

export type AdminExportRow = {
    id: string;
    username: string;
    createdAt: Date;
    /** A pessoa inteira (os campos de pessoa do montador). */
    userData: PersonExportRow;
    rules: { name: string };
};

export type CourseExportRow = {
    id: string;
    name: string;
    description: string;
    eventNumber: string | null;
    status: string;
    startTime: Date;
    endTime: Date;
    registrationDeadline: Date | null;
    workloadHours: number;
    price: number;
    minStudents: number;
    preEnrolled: number;
    waitlist: number;
    observations: string | null;
    createdAt: Date;
    /** Vagas do próprio curso (decisão 008); null = capacidade da sala principal. */
    seats: number | null;
    /** Sala principal; null = curso sem horário em sala. */
    room: {
 name: string;
maxCapacity: number 
} | null;
    instructors: {
 title: string | null;
instructor: { userData: { name: string } } 
}[];
    courseUserRegistration: { confirmed: boolean }[];
};

export type RegistrationExportRow = {
    id: string;
    confirmed: boolean;
    /** Presença: true presente, false faltou, null sem marcar. */
    attended: boolean | null;
    createdAt: Date;
    ficha: { id: string } | null;
    course: {
 name: string;
eventNumber: string | null;
startTime: Date 
};
    /** A pessoa inteira (os campos de pessoa do montador). */
    userData: PersonExportRow;
};

export type ContactMessageExportRow = {
    id: string;
    name: string;
    email: string;
    phone: string | null;
    subject: string | null;
    message: string;
    read: boolean;
    createdAt: Date;
};

export type UnimedExportRow = {
    id: string;
    dataAdesao: Date | null;
    tipoMovimento: string | null;
    tipoDependente: string | null;
    grauDependencia: string | null;
    cns: string | null;
    nomeMae: string | null;
    profissao: string | null;
    plano: string | null;
    matricula: string | null;
    empresa: string | null;
    contratante: string | null;
    motivo: string | null;
    obs: string | null;
    createdAt: Date;
    titularName: string | null;
    /** A pessoa inteira (os campos de pessoa do montador). */
    userData: PersonExportRow;
};

export type AuditLogExportRow = {
    id: string;
    method: string;
    path: string;
    entity: string;
    targetLabel: string | null;
    ip: string | null;
    userAgent: string | null;
    location: string | null;
    /** [{ field, before, after }] (lib/audit-diff.ts) ou null. */
    changes: unknown;
    /** O que foi exportado (`ExportAuditLogDetails`) ou null: o PDF muda a frase da coluna "Ação". */
    details: unknown;
    createdAt: Date;
    actorName: string;
};

/** `AuditLog.details` de uma exportação (decisão 006): o que saiu. */
export type ExportAuditLogDetails = {
    formato: 'csv' | 'pdf' | 'xlsx';
    modelo: string | null;
    /** Rótulos, na ordem das colunas. */
    campos: string[];
    escopo: 'seleção' | 'com filtros' | 'todos';
    filtros: {
 nome: string;
valor: string 
}[];
    linhas: number;
};

/** Reserva de sala (evento/reunião), mesmo formato da listagem. */
export type RoomBookingExportRow = RoomBookingItem;

/** Lançamento do Financeiro, como a lista o lê (com categoria, caixa e comprovantes). */
export type FinanceTransactionExportRow = FinanceTransactionWithCategory;

/** Os filtros e a ordem da lista de lançamentos (`to` já no fim do dia). */
export type FinanceTransactionExportFilters = Omit<FinanceTransactionFilters, 'skip' | 'take'>;

export interface ExportRepository {
    people(filters: UserListFilters & ExportSelection & ExportTake): Promise<PersonExportRow[]>;
    companies(filters: CompanyListFilters & ExportSelection & ExportTake): Promise<CompanyExportRow[]>;
    /** `ownerIds`: propriedades dessas pessoas/empresas. */
    properties(filters: ExportSelection & ExportTake & { ownerIds?: string[] }): Promise<PropertyExportRow[]>;
    admins(filters: UserAdminListFilters & ExportSelection & ExportTake): Promise<AdminExportRow[]>;
    /** Nome da regra de acesso, para o filtro em palavras; null se não existe. */
    ruleName(id: string): Promise<string | null>;
    /** `order`: pelo início, do mais cedo (`asc`, o padrão) ou do mais recente (`desc`, a aba Armazenados). */
    courses(filters: CourseListFilters & ExportSelection & ExportTake & { order?: 'asc' | 'desc' }): Promise<CourseExportRow[]>;
    /** `courseIds`: inscrições desses cursos; sem nada, de todos. `confirmed: true`: só as confirmadas. */
    registrations(filters: ExportSelection & ExportTake & {
 courseIds?: string[];
confirmed?: boolean
}): Promise<RegistrationExportRow[]>;
    /**
     * Nome dos cursos não excluídos desses ids, na ordem das inscrições (início, depois nome).
     * Dá o nome do filtro "Curso" quando o curso não deu nenhuma linha.
     */
    courseNames(ids: string[]): Promise<{
 id: string;
name: string
}[]>;
    contactMessages(filters: ContactMessageFilters & ExportSelection & ExportTake): Promise<ContactMessageExportRow[]>;
    unimed(filters: { search?: string } & ExportSelection & ExportTake): Promise<UnimedExportRow[]>;
    /** As linhas da trilha, das mais recentes; no máximo 20.000 (`AUDIT_EXPORT_LIMIT` do adapter). */
    auditLogs(filters: AuditLogFilters): Promise<AuditLogExportRow[]>;
    /** Usuário de um administrador (mesmo excluído), para o filtro "Quem" em palavras; null se não existe. */
    adminUsername(id: string): Promise<string | null>;
    /** Reservas de sala: período (from inclusivo, to exclusivo), sala, tipo, busca ou ids. */
    roomBookings(filters: RoomBookingFilters & ExportTake): Promise<RoomBookingExportRow[]>;
    /** Nome da sala (mesmo excluída), para o filtro "Sala" em palavras; null se não existe. */
    roomName(id: string): Promise<string | null>;
    /** Lançamentos do Financeiro: os mesmos filtros, busca e ordem da lista (`orderBy`). */
    financeTransactions(filters: FinanceTransactionExportFilters & ExportTake): Promise<FinanceTransactionExportRow[]>;
    /** Nome da categoria e do caixa (mesmo excluídos), para os filtros em palavras; null se não existe. */
    financeNames(ids: {
 categoryId?: string;
accountId?: string 
}): Promise<{
 category: string | null;
account: string | null 
}>;
    /** Registra a exportação na trilha de auditoria. */
    logExport(entry: {
        actorId: string;
        path: string;
        targetLabel: string;
        ip: string | null;
        userAgent: string | null;
        /** O que foi exportado (montador de relatórios); null no relatório de cadastros. */
        details?: ExportAuditLogDetails | null;
        /** O status que a rota responde; sem ele, 200 (o da exportação). O documento do navegador responde 204. */
        statusCode?: number;
    }): Promise<{ id: string }>;
}
