import prisma from '../lib/prisma.js';
import { FICTIONAL_DEMO_TEAMS } from '../lib/cricketEngine.js';

export const PLAYER_DEMO_MATCH_ID = 'demo-live-2';

export async function ensureMatchWithDemoSquads(
  matchId = PLAYER_DEMO_MATCH_ID,
  options = {}
) {
  const existing = await prisma.match.findUnique({
    where: { id: matchId },
    include: { squad: { select: { id: true } } },
  });

  if (existing && existing.squad.length >= 22) {
    return existing;
  }

  const seededTeams = [];
  for (const teamDef of FICTIONAL_DEMO_TEAMS) {
    const team = await prisma.team.upsert({
      where: { code: teamDef.code },
      update: {},
      create: {
        code: teamDef.code,
        name: teamDef.name,
        shortName: teamDef.shortName,
      },
    });

    const existingPlayers = await prisma.player.findMany({
      where: { teamId: team.id },
      orderBy: { createdAt: 'asc' },
    });
    const byName = new Map(existingPlayers.map((p) => [p.name, p]));

    const players = [];
    for (const pDef of teamDef.players) {
      let player = byName.get(pDef.name);
      if (!player) {
        player = await prisma.player.create({
          data: {
            name: pDef.name,
            role: pDef.role,
            teamId: team.id,
          },
        });
      }
      players.push({ ...pDef, id: player.id });
    }

    seededTeams.push({ team, players });
  }

  const [teamA, teamB] = seededTeams;

  const match = await prisma.match.upsert({
    where: { id: matchId },
    update: {
      teamAId: teamA.team.id,
      teamBId: teamB.team.id,
      venue: options.venue || 'Krikbuzz Arena (Fictional Demo Venue)',
      format: options.format || 'T20 (Demo)',
      oversLimit: options.oversLimit || 20,
      tossWinnerId: teamA.team.id,
      tossDecision: options.tossDecision || 'BAT',
    },
    create: {
      id: matchId,
      title: options.title || 'MMX vs SST - Live Player-Aware Demo T20',
      status: 'LIVE',
      teamAId: teamA.team.id,
      teamBId: teamB.team.id,
      venue: options.venue || 'Krikbuzz Arena (Fictional Demo Venue)',
      format: options.format || 'T20 (Demo)',
      oversLimit: options.oversLimit || 20,
      tossWinnerId: teamA.team.id,
      tossDecision: options.tossDecision || 'BAT',
    },
  });

  for (const t of seededTeams) {
    for (const p of t.players) {
      await prisma.matchSquadPlayer.upsert({
        where: {
          matchId_playerId: {
            matchId: match.id,
            playerId: p.id,
          },
        },
        update: {},
        create: {
          matchId: match.id,
          teamId: t.team.id,
          playerId: p.id,
          battingOrder: p.battingOrder,
          isPlayingXI: true,
          isCaptain: p.isCaptain,
          isKeeper: p.isKeeper,
        },
      });
    }
  }

  return match;
}
