export default function CreaseCard({ scorecard, loading }) {
  if (loading && !scorecard) {
    return (
      <div
        role="status"
        className="rounded-xl bg-slate-900/70 border border-slate-800 px-4 py-3 text-xs text-slate-400"
      >
        Loading current batters and bowler…
      </div>
    );
  }

  if (!scorecard?.match?.hasPlayerData || !scorecard.currentCrease) {
    return null;
  }

  const { currentCrease, innings = [] } = scorecard;
  const activeInn = innings.find((i) => i.innings === currentCrease.innings) || null;
  const battingRows = activeInn?.batting || [];
  const bowlingRows = activeInn?.bowling || [];

  const findBat = (player) =>
    player ? battingRows.find((r) => r.playerId === player.id) || null : null;
  const findBowl = (player) =>
    player ? bowlingRows.find((r) => r.playerId === player.id) || null : null;

  const strikerStats = findBat(currentCrease.striker);
  const nonStrikerStats = findBat(currentCrease.nonStriker);
  const bowlerStats = findBowl(currentCrease.bowler);

  if (!currentCrease.striker && !currentCrease.nonStriker && !currentCrease.bowler) {
    return null;
  }

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {/* Current Batters */}
      <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
        <div className="px-4 py-2 bg-slate-900/80 border-b border-slate-800 flex items-center justify-between text-[11px] font-semibold text-slate-400">
          <span>Batter</span>
          <div className="flex items-center gap-4 tabular-nums">
            <span className="w-8 text-right">R</span>
            <span className="w-8 text-right">B</span>
            <span className="w-12 text-right">SR</span>
          </div>
        </div>
        <div className="divide-y divide-slate-800/70">
          {[
            { label: "Striker", player: currentCrease.striker, stats: strikerStats, isStriker: true },
            { label: "Non-striker", player: currentCrease.nonStriker, stats: nonStrikerStats, isStriker: false },
          ]
            .filter((row) => row.player)
            .map((row) => (
              <div
                key={row.label}
                className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 truncate">
                  <span className={row.isStriker ? "font-semibold text-white" : "font-medium text-slate-300"}>
                    {row.player.name}
                    {row.isStriker ? <span className="text-emerald-400 ml-0.5">*</span> : null}
                  </span>
                </div>
                <div className="flex items-center gap-4 tabular-nums shrink-0">
                  <span className="w-8 text-right font-semibold text-white">
                    {row.stats?.runs ?? 0}
                  </span>
                  <span className="w-8 text-right text-slate-400">
                    {row.stats?.balls ?? 0}
                  </span>
                  <span className="w-12 text-right text-slate-300">
                    {row.stats?.strikeRate ?? "0.00"}
                  </span>
                </div>
              </div>
            ))}
        </div>
      </div>

      {/* Current Bowler */}
      <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
        <div className="px-4 py-2 bg-slate-900/80 border-b border-slate-800 flex items-center justify-between text-[11px] font-semibold text-slate-400">
          <span>Bowler</span>
          <div className="flex items-center gap-3 tabular-nums">
            <span className="w-8 text-right">O</span>
            <span className="w-8 text-right">R</span>
            <span className="w-7 text-right">W</span>
            <span className="w-12 text-right">ECON</span>
          </div>
        </div>
        {currentCrease.bowler ? (
          <div className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-white truncate">
              {currentCrease.bowler.name}
            </span>
            <div className="flex items-center gap-3 tabular-nums shrink-0">
              <span className="w-8 text-right text-slate-300">{bowlerStats?.overs ?? "0.0"}</span>
              <span className="w-8 text-right text-slate-300">{bowlerStats?.runs ?? 0}</span>
              <span className="w-7 text-right font-semibold text-emerald-400">
                {bowlerStats?.wickets ?? 0}
              </span>
              <span className="w-12 text-right text-slate-300">
                {bowlerStats?.economy ?? "0.00"}
              </span>
            </div>
          </div>
        ) : (
          <p className="px-4 py-2.5 text-xs text-slate-500">No active bowler recorded.</p>
        )}
      </div>
    </div>
  );
}
