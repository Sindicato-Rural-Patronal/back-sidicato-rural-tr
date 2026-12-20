import { describe, expect, it } from 'vitest';
import {
    contactMessageEvent,
    courseRegistrationEvent,
    handledNotificationIds,
    inviteAcceptedEvent,
    NOTIFICATION_SUBJECTS,
    subjectIdsOf,
} from '../notification-events.js';
import type { NotificationRef } from '../notification-events.js';

const ref = (id: string, type: string, entityId: string | null): NotificationRef => ({ id,
type,
entityId });

describe('avisos que acompanham o assunto (SR-210)', () => {
    it('inscrição e mensagem têm assunto; convite aceito não', () => {
        expect(NOTIFICATION_SUBJECTS).toEqual({
            COURSE_REGISTRATION: 'registration',
            CONTACT_MESSAGE: 'contactMessage',
        });
        // O entityId gravado por cada evento é o id do assunto.
        expect(courseRegistrationEvent({ courseId: 'c',
courseName: 'Soja',
personName: 'Ana',
registrationId: 'r1' }))
            .toMatchObject({ type: 'COURSE_REGISTRATION',
entityId: 'r1' });
        expect(contactMessageEvent({ messageId: 'm1',
name: 'Ana' })).toMatchObject({ type: 'CONTACT_MESSAGE',
entityId: 'm1' });
        expect(inviteAcceptedEvent({ personName: 'Ana',
userDataId: 'u1' }).type).toBe('INVITE_ACCEPTED');
    });

    it('subjectIdsOf separa os ids por assunto, sem repetir e sem os que não têm assunto', () => {
        const refs = [
            ref('n1', 'COURSE_REGISTRATION', 'r1'),
            ref('n2', 'COURSE_REGISTRATION', 'r2'),
            ref('n3', 'COURSE_REGISTRATION', 'r1'),
            ref('n4', 'CONTACT_MESSAGE', 'm1'),
            ref('n5', 'INVITE_ACCEPTED', 'u1'),
            ref('n6', 'CONTACT_MESSAGE', null),
            ref('n7', 'OUTRO_TIPO', 'x1'),
        ];
        expect(subjectIdsOf(refs)).toEqual({ registration: ['r1', 'r2'],
contactMessage: ['m1'] });
        expect(subjectIdsOf([])).toEqual({ registration: [],
contactMessage: [] });
    });

    it('handledNotificationIds: tratado = assunto fora dos abertos; sem assunto ou sem entityId nunca', () => {
        const refs = [
            ref('aberta', 'COURSE_REGISTRATION', 'r1'),
            ref('confirmada', 'COURSE_REGISTRATION', 'r2'),
            ref('mensagem-nova', 'CONTACT_MESSAGE', 'm1'),
            ref('mensagem-lida', 'CONTACT_MESSAGE', 'm2'),
            ref('convite', 'INVITE_ACCEPTED', 'u1'),
            ref('antiga', 'CONTACT_MESSAGE', null),
        ];
        const open = { registration: new Set(['r1']),
contactMessage: new Set(['m1']) };
        expect([...handledNotificationIds(refs, open)].sort()).toEqual(['confirmada', 'mensagem-lida']);
    });

    it('o mesmo assunto em mais de um aviso: todos saem juntos', () => {
        const refs = [ref('n1', 'COURSE_REGISTRATION', 'r1'), ref('n2', 'COURSE_REGISTRATION', 'r1')];
        expect([...handledNotificationIds(refs, { registration: new Set(),
contactMessage: new Set() })]).toEqual(['n1', 'n2']);
        expect(handledNotificationIds(refs, { registration: new Set(['r1']),
contactMessage: new Set() }).size).toBe(0);
    });
});
