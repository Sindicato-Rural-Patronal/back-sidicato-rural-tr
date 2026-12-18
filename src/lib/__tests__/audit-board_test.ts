import { describe, it, expect } from 'vitest';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { deriveAuditEntity } from '../audit-entity.js';
import { AUDIT_ENTITY_NOUNS, describeAuditAction } from '../audit-sentence.js';
import { shouldSnapshot, snapshotTarget } from '../audit-snapshot.js';
import { diffSnapshots, removedSnapshot } from '../audit-diff.js';

// Diretoria no site (decisão 009, item 6) na trilha de auditoria.
const TERM = '3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b';
const MEMBER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

function sentence(method: string, path: string, targetLabel: string | null = null) {
    return describeAuditAction({ method,
        path,
        entity: deriveAuditEntity(path),
        targetLabel });
}

describe('auditoria: diretoria', () => {
    it('entidade "Diretoria", "gestão da diretoria" no feminino', () => {
        for (const path of ['/admin/board-terms', `/admin/board-terms/${TERM}`, `/admin/board-terms/${TERM}/members`,
            `/admin/board-terms/${TERM}/members/${MEMBER}`, `/admin/board-terms/${TERM}/members/reorder`]) {
            expect(deriveAuditEntity(path), path).toBe('Diretoria');
        }
        expect(AUDIT_ENTITY_NOUNS.Diretoria).toEqual({ noun: 'gestão da diretoria',
            g: 'f' });
    });

    it('frases da gestão', () => {
        expect(sentence('POST', '/admin/board-terms', 'Gestão 2024–2027')).toBe('Criou a gestão da diretoria "Gestão 2024–2027"');
        expect(sentence('PATCH', `/admin/board-terms/${TERM}`, 'Gestão 2024–2027')).toBe('Editou a gestão da diretoria "Gestão 2024–2027"');
        expect(sentence('DELETE', `/admin/board-terms/${TERM}`, 'Gestão 2024–2027')).toBe('Excluiu a gestão da diretoria "Gestão 2024–2027"');
        expect(sentence('POST', '/admin/board-terms')).toBe('Criou uma gestão da diretoria');
    });

    it('frases dos membros', () => {
        const label = 'JOAO DA SILVA — Presidente (Gestão 2024–2027)';
        expect(sentence('POST', `/admin/board-terms/${TERM}/members`, label))
            .toBe(`Adicionou "${label}" à diretoria`);
        expect(sentence('PATCH', `/admin/board-terms/${TERM}/members/${MEMBER}`, label))
            .toBe(`Editou "${label}" na diretoria`);
        expect(sentence('DELETE', `/admin/board-terms/${TERM}/members/${MEMBER}`, label))
            .toBe(`Tirou "${label}" da diretoria`);
        expect(sentence('PATCH', `/admin/board-terms/${TERM}/members/reorder`, 'Gestão 2024–2027'))
            .toBe('Reordenou a diretoria "Gestão 2024–2027"');
        expect(sentence('PATCH', `/admin/board-terms/${TERM}/members/reorder`)).toBe('Reordenou a diretoria');
        expect(sentence('DELETE', `/admin/board-terms/${TERM}/members/${MEMBER}`)).toBe('Tirou uma pessoa da diretoria');
    });

    it('antes e depois: gestão e membro (o reorder não lê)', () => {
        expect(shouldSnapshot('PATCH', `/admin/board-terms/${TERM}`)).toBe(true);
        expect(shouldSnapshot('DELETE', `/admin/board-terms/${TERM}`)).toBe(true);
        expect(shouldSnapshot('PATCH', `/admin/board-terms/${TERM}/members/${MEMBER}`)).toBe(true);
        expect(shouldSnapshot('DELETE', `/admin/board-terms/${TERM}/members/${MEMBER}`)).toBe(true);
        expect(shouldSnapshot('PATCH', `/admin/board-terms/${TERM}/members/reorder`)).toBe(false);
    });

    it('gestão: datas em AAAA-MM-DD e os membros numa linha, na ordem do site', async () => {
        const prisma = {
            boardTerm: {
                findUnique: async () => ({
                    name: 'Gestão 2024–2027',
                    startDate: new Date('2024-01-01T00:00:00.000Z'),
                    endDate: new Date('2027-12-31T00:00:00.000Z'),
                    isPublished: true,
                    members: [
                        { section: 'CONSELHO_FISCAL',
                            position: null,
                            isSubstitute: true,
                            showPhoto: false,
                            order: 1,
                            createdAt: new Date(),
                            userData: { name: 'MARIA',
                                avatar: null } },
                        { section: 'DIRETORIA',
                            position: 'Presidente',
                            isSubstitute: false,
                            showPhoto: true,
                            order: 0,
                            createdAt: new Date(),
                            userData: { name: 'JOAO',
                                avatar: null } },
                    ],
                }),
            },
        } as unknown as PrismaClient;
        const snap = await snapshotTarget(prisma, 'DELETE', `/admin/board-terms/${TERM}`, null);
        expect(snap).toEqual({
            name: 'Gestão 2024–2027',
            startDate: '2024-01-01',
            endDate: '2027-12-31',
            isPublished: true,
            members: 'Diretoria executiva: Presidente JOAO, Conselho fiscal: Suplente MARIA',
        });
        expect(removedSnapshot(snap)).toContainEqual({ field: 'members',
            before: 'Diretoria executiva: Presidente JOAO, Conselho fiscal: Suplente MARIA',
            after: null });
    });

    it('membro: grupo pelo rótulo, pessoa e gestão pelo nome, sem ids', async () => {
        const row = { section: 'DIRETORIA',
            position: 'Presidente',
            isSubstitute: false,
            showPhoto: false,
            order: 0,
            userData: { name: 'JOAO' },
            term: { name: 'Gestão 2024–2027' } };
        const prisma = (r: typeof row) => ({ boardMember: { findUnique: async () => r } }) as unknown as PrismaClient;
        const path = `/admin/board-terms/${TERM}/members/${MEMBER}`;
        const before = await snapshotTarget(prisma(row), 'PATCH', path, null);
        expect(before).toEqual({ section: 'Diretoria executiva',
            position: 'Presidente',
            isSubstitute: false,
            showPhoto: false,
            order: 0,
            person: 'JOAO',
            term: 'Gestão 2024–2027' });
        const after = await snapshotTarget(prisma({ ...row,
            section: 'DELEGADOS',
            showPhoto: true,
            order: 4 }), 'PATCH', path, null);
        expect(diffSnapshots(before, after)).toEqual([
            { field: 'section',
                before: 'Diretoria executiva',
                after: 'Delegados representantes' },
            { field: 'showPhoto',
                before: false,
                after: true },
            { field: 'order',
                before: 0,
                after: 4 },
        ]);
    });
});
