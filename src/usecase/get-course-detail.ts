import type {
    CourseRepository,
    CourseWithDetails,
    CourseStatus,
} from '../ports/external/course-repository.js';
import { CourseNotFoundError } from '../errors/not-found.js';
import { courseSeats, deadlineTime } from '../lib/course-registration-rules.js';
import { scheduleHours, scheduleKind, type ScheduleKind } from '../lib/course-schedule.js';

/** Um horário da programação no detalhe (decisão 008, item 6.3). Hora de parede em ISO. */
export type CourseScheduleEntry = {
    id: string;
    startTime: string;
    endTime: string;
    place: {
        kind: 'ROOM' | 'EXTERNAL';
        id: string;
        name: string;
        /** Só no local externo (aparece no site); null na sala. */
        description: string | null;
    };
};

/** Mais de um lugar na programação. */
export const VARIOS_LOCAIS = 'Vários locais';

export type CourseFrontendDetail = {
    id: string;
    status: CourseStatus;
    title: string;
    description: string;
    /** As vagas que valem: `seats` ou a capacidade da sala principal (decisão 008, item 6.8). */
    maxStudents: number;
    /** Vagas do próprio curso; null = capacidade da sala principal. */
    seats: number | null;
    /** Sala principal; null = curso sem horário em sala. */
    roomId: string | null;
    minStudents: number;
    enrolled: number;
    preEnrolled: number;
    waitlist: number;
    coverImage: string | null;
    /** Miniatura WebP da capa (cards); null → usar coverImage. */
    coverImageThumb: string | null;
    price: number;
    startDate: string;
    endDate: string;
    startTime: string;
    endTime: string;
    workloadHours: number;
    /** O lugar único da programação, `Vários locais`, ou (sem horário) a sala principal. */
    location: string;
    scheduleKind: ScheduleKind;
    /** Soma dos horários em horas, uma casa decimal. */
    scheduleHours: number;
    /** Horários ativos, por início. */
    schedule: CourseScheduleEntry[];
    instructorName: string;
    instructors: {
        id: string;
        /** Pessoa do cadastro (UserData) do instrutor. */
        userDataId: string;
        title: string | null;
        category: string | null;
        name: string;
        bio: string | null;
        avatar: string | null;
        linkedin: string | null;
        instagram: string | null;
        facebook: string | null;
    }[];
    /** Dia do prazo, "AAAA-MM-DD". */
    registrationDeadline: string | null;
    /** Hora do prazo "HH:MM" quando o painel informou; null = vale o dia inteiro. */
    registrationDeadlineTime: string | null;
    observations: string | null;
    eventNumber: string | null;
    photoGallery: {
        id: string;
        url: string;
        caption: string;
    }[];
};

function scheduleOf(course: CourseWithDetails): CourseScheduleEntry[] {
    return (course.sessions ?? []).map(s => ({
        id: s.id,
        startTime: s.startTime.toISOString(),
        endTime: s.endTime.toISOString(),
        place: s.room
            ? { kind: 'ROOM' as const,
                id: s.room.id,
                name: s.room.name,
                description: null }
            : { kind: 'EXTERNAL' as const,
                id: s.externalPlace?.id ?? '',
                name: s.externalPlace?.name ?? '',
                description: s.externalPlace?.description ?? null },
    }));
}

/** O nome do lugar quando é um só; `Vários locais`; sem horário, a sala principal. */
function locationOf(course: CourseWithDetails, schedule: CourseScheduleEntry[]): string {
    const places = new Map(schedule.map(s => [`${s.place.kind}:${s.place.id}`, s.place.name]));
    if (places.size === 1) return [...places.values()][0];
    if (places.size > 1) return VARIOS_LOCAIS;
    return course.room?.name ?? '';
}

export function mapToFrontend(course: CourseWithDetails): CourseFrontendDetail {
    const instructorName = course.instructors[0]?.instructor?.userData?.name ?? '';
    const sessions = course.sessions ?? [];
    const schedule = scheduleOf(course);
    return {
        id: course.id,
        status: course.status,
        title: course.name,
        description: course.description,
        maxStudents: courseSeats(course),
        seats: course.seats ?? null,
        roomId: course.roomId ?? null,
        minStudents: course.minStudents,
        enrolled: course._count.courseUserRegistration,
        preEnrolled: course.preEnrolled,
        waitlist: course.waitlist,
        coverImage: course.bannerUrl ?? null,
        coverImageThumb: course.bannerThumbUrl ?? null,
        price: course.price,
        startDate: course.startTime.toISOString().split('T')[0],
        endDate: course.endTime.toISOString().split('T')[0],
        startTime: course.startTime.toISOString().split('T')[1].slice(0, 5),
        endTime: course.endTime.toISOString().split('T')[1].slice(0, 5),
        workloadHours: course.workloadHours,
        location: locationOf(course, schedule),
        scheduleKind: scheduleKind(sessions, course.roomId ?? null),
        scheduleHours: scheduleHours(sessions),
        schedule,
        instructorName,
        instructors: course.instructors.map((ci) => ({
            id: ci.id,
            userDataId: ci.instructor?.userData?.id ?? '',
            title: ci.title ?? null,
            category: ci.category ?? null,
            name: ci.instructor?.userData?.name ?? '',
            bio: ci.instructor?.bio ?? null,
            avatar: ci.instructor?.userData?.avatar ?? null,
            linkedin: ci.instructor?.linkedin ?? null,
            instagram: ci.instructor?.instagram ?? null,
            facebook: ci.instructor?.facebook ?? null,
        })),
        registrationDeadline: course.registrationDeadline?.toISOString().split('T')[0] ?? null,
        registrationDeadlineTime: deadlineTime(course.registrationDeadline),
        observations: course.observations ?? null,
        eventNumber: course.eventNumber ?? null,
        photoGallery: course.photos.map(
            (p: {
 id: string;
url: string;
caption: string | null 
}) => ({
                id: p.id,
                url: p.url,
                caption: p.caption ?? '',
            }),
        ),
    };
}

type GetCourseDetailResponse = {
    error?: Error;
    course?: CourseFrontendDetail;
};

export class GetCourseDetailUseCase {
    constructor(private readonly courseRepository: CourseRepository) {}

    async execute(id: string): Promise<GetCourseDetailResponse> {
        const course = await this.courseRepository.findById(id);
        if (!course) {
            return { error: new CourseNotFoundError() };
        }
        if (course.status === 'UNPUBLISHED') {
            return { error: new CourseNotFoundError() };
        }
        return { course: mapToFrontend(course) };
    }
}
