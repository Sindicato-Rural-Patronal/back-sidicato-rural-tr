export class ConflictError extends Error {}

// O CPF é a identidade da pessoa: é o único dado de cadastro que não pode repetir
// (e-mail e telefone podem ser do casal, da família).
export class CpfAlreadyInUseError extends ConflictError {
    constructor() {
        super('CPF já cadastrado para outra pessoa.');
        this.name = 'CpfAlreadyInUseError';
    }
}

export class RuleInUseError extends ConflictError {
    constructor() {
        super('Regra em uso por um ou mais administradores — não pode ser removida.');
        this.name = 'RuleInUseError';
    }
}

export class RoomNameAlreadyExistsError extends ConflictError {
    constructor() {
        super('Essa sala já está cadastrada.');
        this.name = 'RoomNameAlreadyExistsError';
    }
}

export class RoomHasCoursesError extends ConflictError {
    constructor() {
        super('Sala com cursos marcados que ainda não terminaram. Exclua ou remarque esses cursos antes.');
        this.name = 'RoomHasCoursesError';
    }
}

export class RoomHasBookingsError extends ConflictError {
    constructor() {
        super('Sala com reservas (eventos ou reuniões) marcadas e não pode ser removida.');
        this.name = 'RoomHasBookingsError';
    }
}

export class RgAlreadyInUseError extends ConflictError {
    constructor() {
        super('RG already in use');
        this.name = 'RgAlreadyInUseError';
    }
}

export class UsernameAlreadyExistsError extends ConflictError {
    constructor() {
        super('Username already exists');
        this.name = 'UsernameAlreadyExistsError';
    }
}

export class AdminAccountAlreadyExistsError extends ConflictError {
    constructor() {
        super('This user already has an admin account');
        this.name = 'AdminAccountAlreadyExistsError';
    }
}

export class CourseRegistrationAlreadyExistsError extends ConflictError {
    constructor() {
        super('Esta pessoa já está inscrita neste curso.');
        this.name = 'CourseRegistrationAlreadyExistsError';
    }
}

export class InstructorAlreadyExistsError extends ConflictError {
    constructor() {
        super('User is already an instructor');
        this.name = 'InstructorAlreadyExistsError';
    }
}

export class InstructorAlreadyAssignedError extends ConflictError {
    constructor() {
        super('Instructor already assigned to this course');
        this.name = 'InstructorAlreadyAssignedError';
    }
}

export class UnimedBeneficiarioAlreadyExistsError extends ConflictError {
    constructor() {
        super('Este usuário já possui cadastro de beneficiário Unimed.');
        this.name = 'UnimedBeneficiarioAlreadyExistsError';
    }
}

export class ConvenioSlugAlreadyExistsError extends ConflictError {
    constructor() {
        super('Já existe um convênio com este endereço de página.');
        this.name = 'ConvenioSlugAlreadyExistsError';
    }
}

export class CompanyCnpjAlreadyExistsError extends ConflictError {
    constructor() {
        super('Já existe uma empresa ativa com este CNPJ.');
        this.name = 'CompanyCnpjAlreadyExistsError';
    }
}

export class PublicContactAlreadyExistsError extends ConflictError {
    constructor() {
        super('Esta pessoa já é um contato público.');
        this.name = 'PublicContactAlreadyExistsError';
    }
}

export class CompanyMemberAlreadyExistsError extends ConflictError {
    constructor() {
        super('Esta pessoa já está vinculada a esta empresa. Edite o título no vínculo existente.');
        this.name = 'CompanyMemberAlreadyExistsError';
    }
}

// Juntar dois cadastros da mesma pessoa (item "possíveis duplicados").
export class MergeDifferentCpfError extends ConflictError {
    constructor() {
        super('Cadastros com CPFs diferentes não podem ser juntados.');
        this.name = 'MergeDifferentCpfError';
    }
}

export class MergeBothHaveLoginError extends ConflictError {
    constructor() {
        // UserAdmin.userDataId é único (conta mesmo a excluída), então só dá para
        // juntar quando um dos dois cadastros nunca teve login.
        super(
            'Os dois cadastros têm conta de acesso ao painel. Só é possível juntar quando apenas um deles tem login.',
        );
        this.name = 'MergeBothHaveLoginError';
    }
}

// Nº do lançamento do Financeiro (decisão 005, item 2): único para sempre,
// inclusive entre os excluídos.
export class FinanceNumberInUseError extends ConflictError {
    constructor(number: number, deleted: boolean) {
        super(
            deleted
                ? `O número ${number} já é de um lançamento excluído.`
                : `O número ${number} já é de outro lançamento.`,
        );
        this.name = 'FinanceNumberInUseError';
    }
}

// Diretoria no site (decisão 009): a mesma pessoa não entra duas vezes no mesmo
// grupo da gestão (índice parcial BoardMember_term_section_person_active_key).
export class BoardMemberAlreadyExistsError extends ConflictError {
    constructor() {
        super('Esta pessoa já está neste grupo da gestão.');
        this.name = 'BoardMemberAlreadyExistsError';
    }
}
