import { describe, expect, it } from 'vitest';

import {
  dueNotices,
  emailFor,
  localParts,
  snoozeDue,
  type CalendarEvent,
  type Subscription,
  type WeekDay,
} from '../../../supabase/functions/push-cron/due';

/*
 * O que a Edge Function push-cron manda em cada tick — T2 de
 * .claude/skills/phase-026-notificacoes/PLANO.md (ele, 2026-10-17, "começa pelo 2").
 * O cron corre de 5 em 5 minutos; cada janela tem 5 minutos.
 */

// Seg Peito+Tríceps · Ter Perna · Qua Costas+Bíceps · Qui descanso · Sex Ombro+Bíceps+Perna
// · Sáb Full Body · Dom descanso — a semana partilhada.
const WEEK: WeekDay[] = [
  { no: 1, name: 'Peito + Tríceps', rest: false, exercises: 6, sets: 20 },
  { no: 2, name: 'Perna', rest: false, exercises: 6, sets: 20 },
  { no: 3, name: 'Costas + Bíceps', rest: false, exercises: 6, sets: 20 },
  { no: 4, name: 'Descanso', rest: true },
  { no: 5, name: 'Ombro + Bíceps + Perna', rest: false, exercises: 6, sets: 20 },
  { no: 6, name: 'Full Body', rest: false, exercises: 18, sets: 60 },
  { no: 7, name: 'Descanso', rest: true },
];

const sub = (over: Partial<Subscription> = {}): Subscription => ({
  user_id: 'u1',
  tz: 'Europe/Lisbon',
  locale: 'pt',
  week: WEEK,
  daily: true,
  trainer: true,
  weekly: true,
  events: true,
  snooze_until: null,
  ...over,
});

// 2026-10-16 é sexta-feira; Lisboa está em UTC+1 (hora de verão até 25 de outubro).
const at = (iso: string) => new Date(iso);

describe('a hora no fuso do aparelho', () => {
  it('lê a data, o dia da semana (0 = segunda) e os minutos', () => {
    expect(localParts(at('2026-10-16T09:02:00Z'), 'Europe/Lisbon')).toEqual({
      date: '2026-10-16',
      weekday: 4,
      minutes: 10 * 60 + 2,
    });
    expect(localParts(at('2026-10-16T09:02:00Z'), 'America/Sao_Paulo').minutes).toBe(6 * 60 + 2);
  });
});

describe('Treino do dia', () => {
  it('às 10:00 locais de um dia de treino, com o dia, o volume e as duas ações', () => {
    const [n] = dueNotices(sub(), at('2026-10-16T09:00:00Z'), [], []);
    expect(n).toMatchObject({
      kind: 'daily',
      key: '2026-10-16',
      title: 'Treino às 10h · Ombro + Bíceps + Perna',
      body: '6 exercícios, 20 séries.',
      url: 'treino/5',
      startUrl: 'treino/5/executar',
    });
    expect(n.actions?.map((a) => a.action)).toEqual(['start', 'snooze']);
  });

  it('sábado é o último dia de treino da semana, e o aviso di-lo', () => {
    const [n] = dueNotices(sub(), at('2026-10-17T09:03:00Z'), [], []);
    expect(n.body).toBe('18 exercícios, 60 séries. É o último dia de treino da semana.');
  });

  it('fora da janela, num descanso ou desligado não manda nada', () => {
    expect(dueNotices(sub(), at('2026-10-16T09:05:00Z'), [], [])).toEqual([]);
    expect(dueNotices(sub(), at('2026-10-15T09:00:00Z'), [], [])).toEqual([]);
    expect(dueNotices(sub({ daily: false }), at('2026-10-16T09:00:00Z'), [], [])).toEqual([]);
    expect(dueNotices(sub({ week: [] }), at('2026-10-16T09:00:00Z'), [], [])).toEqual([]);
  });

  it('noutra língua, o texto vem nessa língua', () => {
    const [n] = dueNotices(sub({ locale: 'en' }), at('2026-10-16T09:00:00Z'), [], []);
    expect(n.title).toBe('Training at 10 · Ombro + Bíceps + Perna');
    expect(n.actions?.[1].title).toBe('Snooze 15 min');
  });

  it('o Adiar 15 min volta no primeiro tick depois da hora', () => {
    const s = sub({ snooze_until: '2026-10-16T09:15:30Z' });
    expect(snoozeDue(s, at('2026-10-16T09:10:00Z'))).toBe(false);
    expect(snoozeDue(s, at('2026-10-16T09:15:00Z'))).toBe(true);
    expect(snoozeDue(sub(), at('2026-10-16T09:15:00Z'))).toBe(false);
  });
});

describe('Sessão com o treinador', () => {
  const booking = { id: 'b1', starts_at: '2026-10-16T17:30:00Z', trainer_name: 'Rita' };

  it('uma hora antes, com o nome e a hora local', () => {
    const [n] = dueNotices(sub(), at('2026-10-16T16:30:00Z'), [booking], []);
    expect(n).toMatchObject({ kind: 'trainer', key: 'b1', body: 'Rita, às 18:30.', url: 'equipa' });
  });

  it('só num tick: o anterior e o seguinte não mandam', () => {
    expect(dueNotices(sub(), at('2026-10-16T16:25:00Z'), [booking], [])).toEqual([]);
    expect(dueNotices(sub(), at('2026-10-16T16:35:00Z'), [booking], [])).toEqual([]);
  });

  it('sem nome do treinador diz só a hora; desligado não manda', () => {
    const [n] = dueNotices(sub(), at('2026-10-16T16:30:00Z'), [{ ...booking, trainer_name: null }], []);
    expect(n.body).toBe('Às 18:30.');
    expect(dueNotices(sub({ trainer: false }), at('2026-10-16T16:30:00Z'), [booking], [])).toEqual([]);
  });
});

describe('Resumo de domingo', () => {
  it('domingo às 20:00 locais, a contar só de segunda até hoje', () => {
    const sessions = [
      '2026-10-11T18:00:00Z', // domingo anterior: não conta
      '2026-10-12T18:00:00Z',
      '2026-10-13T18:00:00Z',
      '2026-10-16T18:00:00Z',
    ];
    const [n] = dueNotices(sub(), at('2026-10-18T19:00:00Z'), [], sessions);
    expect(n).toMatchObject({ kind: 'weekly', key: '2026-10-18', body: '3 sessões esta semana.', url: 'progresso' });
  });

  it('sem sessões di-lo, e noutro dia ou desligado não manda', () => {
    expect(dueNotices(sub(), at('2026-10-18T19:00:00Z'), [], [])[0].body).toBe('Nenhuma sessão esta semana.');
    expect(dueNotices(sub(), at('2026-10-17T19:00:00Z'), [], [])).toEqual([]);
    expect(dueNotices(sub({ weekly: false }), at('2026-10-18T19:00:00Z'), [], [])).toEqual([]);
  });
});

/*
 * notificacoes-por-email, T2 — .claude/skills/notificacoes-por-email/PLANO.md (B1).
 * Ele, 2026-12-03: "tudo que é evento criado ou marcado pelos usuários e os treinadores,
 * como está para o telefone". Os eventos do Calendário passam a ser o 4.º aviso do servidor.
 * Hora no frame 1 de proto/v2/13-notificacoes.html: "À hora do evento, ou às 09:00 se não tiver hora".
 */
describe('Eventos do calendário', () => {
  // 2026-12-03 é quinta-feira; em dezembro Lisboa está em UTC+0.
  const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
    id: 'e1',
    local_date: '2026-12-03',
    local_time: '18:30',
    title: 'Fisioterapia',
    note: 'Levar a faixa elástica.',
    ...over,
  });

  it('à hora do evento, com o título e o texto do frame 6', () => {
    const [n] = dueNotices(sub(), at('2026-12-03T18:30:00Z'), [], [], [ev()]);
    expect(n).toMatchObject({
      kind: 'event',
      key: 'e1@2026-12-03',
      title: 'Hoje às 18:30 · Fisioterapia',
      body: 'Quinta-feira, 3 de dezembro. A nota que escreveste: "Levar a faixa elástica."',
      url: 'calendario?dia=2026-12-03',
    });
  });

  it('só num tick: o anterior e o seguinte não mandam', () => {
    expect(dueNotices(sub(), at('2026-12-03T18:25:00Z'), [], [], [ev()])).toEqual([]);
    expect(dueNotices(sub(), at('2026-12-03T18:35:00Z'), [], [], [ev()])).toEqual([]);
  });

  it('sem hora, às 09:00 locais; sem nota, só a data', () => {
    const [n] = dueNotices(sub(), at('2026-12-03T09:00:00Z'), [], [], [ev({ local_time: null, note: null })]);
    expect(n.title).toBe('Hoje · Fisioterapia');
    expect(n.body).toBe('Quinta-feira, 3 de dezembro.');
  });

  it('noutro dia, desligado na conta ou no evento, não manda', () => {
    expect(dueNotices(sub(), at('2026-12-03T18:30:00Z'), [], [], [ev({ local_date: '2026-12-04' })])).toEqual([]);
    expect(dueNotices(sub({ events: false }), at('2026-12-03T18:30:00Z'), [], [], [ev()])).toEqual([]);
    expect(dueNotices(sub(), at('2026-12-03T18:30:00Z'), [], [], [ev({ notify: false })])).toEqual([]);
  });

  it('a hora é a do fuso do aparelho', () => {
    // 18:30 em São Paulo (UTC-3) são 21:30 UTC.
    expect(dueNotices(sub({ tz: 'America/Sao_Paulo' }), at('2026-12-03T21:30:00Z'), [], [], [ev()])).toHaveLength(1);
    expect(dueNotices(sub({ tz: 'America/Sao_Paulo' }), at('2026-12-03T18:30:00Z'), [], [], [ev()])).toEqual([]);
  });

  it('nas outras línguas', () => {
    const t = (locale: Subscription['locale']) =>
      dueNotices(sub({ locale }), at('2026-12-03T18:30:00Z'), [], [], [ev()])[0];
    expect(t('en').title).toBe('Today at 18:30 · Fisioterapia');
    // A vírgula depois do dia da semana muda com a versão do ICU (Node e Deno não têm a mesma).
    expect(t('en').body).toMatch(/^Thursday,? 3 December\. Your note: "Levar a faixa elástica\."$/);
    expect(t('es').title).toBe('Hoy a las 18:30 · Fisioterapia');
    expect(t('fr').title).toBe("Aujourd'hui à 18:30 · Fisioterapia");
  });

  it('uma conta antiga, sem a coluna events, recebe os eventos', () => {
    const old = sub();
    delete (old as Partial<Subscription>).events;
    expect(dueNotices(old, at('2026-12-03T18:30:00Z'), [], [], [ev()])).toHaveLength(1);
  });
});

describe('o e-mail de um aviso', () => {
  const notice = dueNotices(sub(), at('2026-12-03T18:30:00Z'), [], [], [
    { id: 'e1', local_date: '2026-12-03', local_time: '18:30', title: 'Fisio <b>', note: null },
  ])[0];

  it('o assunto é o título do aviso; o botão leva ao dia do evento', () => {
    const m = emailFor(notice, 'pt', 'https://app.exemplo.pt/');
    expect(m.subject).toBe('Hoje às 18:30 · Fisio <b>');
    expect(m.html).toContain('href="https://app.exemplo.pt/calendario?dia=2026-12-03"');
    expect(m.html).toContain('Abrir a app');
    expect(m.text).toContain('https://app.exemplo.pt/calendario?dia=2026-12-03');
  });

  it('escapa o que a pessoa escreveu', () => {
    const m = emailFor(notice, 'pt', 'https://app.exemplo.pt');
    expect(m.html).toContain('Fisio &lt;b&gt;');
    expect(m.html).not.toContain('Fisio <b>');
  });

  it('diz porque o recebes e onde se desliga, na língua da conta', () => {
    expect(emailFor(notice, 'pt', 'https://a').text).toContain('Perfil › Definições › Notificações');
    expect(emailFor(notice, 'en', 'https://a').html).toContain('Open the app');
  });
});
