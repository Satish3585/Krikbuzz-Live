export default function ScorecardPanel({
  scorecard,
  loading,
  error,
  onRetry,
  activeViewInnings,
  onSelectInnings,
  fallbackInningsList,
  fallbackStatsFn,
  fallbackFow,
}) {
  if (error) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-red-500/30 bg-red-500/10 p-5 flex flex-wrap items-center justify-between gap-3 text-sm text-red-200"
      >
        <span>{error}</span>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg bg-red-500/20 hover:bg-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
        >
          Retry
        </button>
      </div>
    );
  }

  if (loading && !scorecard) {
    return (
      <div
        role="status"
        className="rounded-xl bg-[#111827] border border-slate-800 p-8 text-center text-sm text-slate-400"
      >
        Loading scorecard…
      </div>
    );
  }

  const inningsList = scorecard?.innings || [];
  const hasPlayerData = Boolean(scorecard?.match?.hasPlayerData);
  const activeInn =
    inningsList.find((i) => i.innings === activeViewInnings) || inningsList.at(-1) || null;

  // Legacy / playerless fallback — never fabricate player names or stats
  if (!scorecard || !hasPlayerData) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">Innings Scorecard</h3>
            <span className="text-xs text-slate-400">
              Team totals only — no player identities stored for this match
            </span>
          </div>
          {fallbackInningsList.length === 0 ? (
            <p className="p-6 text-sm text-slate-400">No innings recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-900 text-[11px] font-semibold text-slate-400">
                  <tr>
                    <th className="px-5 py-3">Innings</th>
                    <th className="px-5 py-3">Team</th>
                    <th className="px-5 py-3 text-right">Total</th>
                    <th className="px-5 py-3 text-right">Overs</th>
                    <th className="px-5 py-3 text-right">RR</th>
                    <th className="px-5 py-3 text-right">Extras</th>
                    <th className="px-5 py-3 text-right">4s / 6s</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {fallbackInningsList.map((inn) => {
                    const st = fallbackStatsFn(inn);
                    const team = inn % 2 === 1 ? "IND" : "AUS";
                    return (
                      <tr key={inn} className="hover:bg-slate-800/40 transition-colors">
                        <td className="px-5 py-3 text-slate-300">#{inn}</td>
                        <td className="px-5 py-3 font-semibold text-white">{team}</td>
                        <td className="px-5 py-3 text-right font-semibold text-emerald-400 tabular-nums">
                          {st.runs}/{st.wickets}
                        </td>
                        <td className="px-5 py-3 text-right tabular-nums text-slate-200">{st.overs}</td>
                        <td className="px-5 py-3 text-right tabular-nums text-slate-200">{st.runRate}</td>
                        <td className="px-5 py-3 text-right tabular-nums text-slate-300">{st.extras}</td>
                        <td className="px-5 py-3 text-right tabular-nums text-slate-300">
                          {st.fours} / {st.sixes}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl bg-[#111827] border border-slate-800 p-5">
          <h3 className="text-sm font-semibold text-white mb-3">
            Fall of Wickets (Innings {activeViewInnings})
          </h3>
          {fallbackFow.length === 0 ? (
            <p className="text-xs text-slate-400">No wickets have fallen in this innings.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {fallbackFow.map((item) => (
                <span
                  key={item.seq}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-1.5 text-xs font-medium text-red-200 tabular-nums"
                >
                  <strong>
                    {item.score}/{item.wicket}
                  </strong>
                  <span className="text-red-300/80">({item.over} ov)</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!activeInn) {
    return (
      <div className="rounded-xl bg-[#111827] border border-slate-800 p-8 text-center text-sm text-slate-400">
        No deliveries recorded yet for this match.
      </div>
    );
  }

  const extras = activeInn.extrasBreakdown || {
    wide: 0,
    noBall: 0,
    bye: 0,
    legBye: 0,
    unspecified: 0,
    total: activeInn.extras || 0,
  };
  const extrasParts = [
    extras.bye ? `b ${extras.bye}` : null,
    extras.legBye ? `lb ${extras.legBye}` : null,
    extras.wide ? `w ${extras.wide}` : null,
    extras.noBall ? `nb ${extras.noBall}` : null,
    extras.unspecified ? `other ${extras.unspecified}` : null,
  ].filter(Boolean);

  return (
    <div className="space-y-4">
      {/* Innings Header Tabs */}
      {inningsList.length > 1 && (
        <div role="tablist" aria-label="Scorecard innings" className="flex flex-wrap gap-2">
          {inningsList.map((inn) => {
            const selected = inn.innings === activeInn.innings;
            return (
              <button
                key={inn.innings}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => onSelectInnings(inn.innings)}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                  selected
                    ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                    : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white"
                }`}
              >
                {inn.battingTeam?.shortName || `Inn ${inn.innings}`}{" "}
                <span className="tabular-nums text-slate-400 ml-1">
                  {inn.runs}/{inn.wickets} ({inn.overs})
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Batting Table */}
      <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
        <div className="px-5 py-3 bg-slate-900/80 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">
            {activeInn.battingTeam?.name || `Innings ${activeInn.innings}`} — Batting
          </h3>
          <span className="text-sm font-semibold text-emerald-400 tabular-nums">
            {activeInn.runs}/{activeInn.wickets}{" "}
            <span className="text-xs font-normal text-slate-400">
              ({activeInn.overs} ov · RR {activeInn.runRate})
            </span>
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs sm:text-sm text-left">
            <thead className="bg-slate-900/50 text-[11px] font-semibold text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-2.5">Batter</th>
                <th className="px-4 py-2.5 hidden sm:table-cell">Dismissal</th>
                <th className="px-3 py-2.5 text-right">R</th>
                <th className="px-3 py-2.5 text-right">B</th>
                <th className="px-3 py-2.5 text-right">4s</th>
                <th className="px-3 py-2.5 text-right">6s</th>
                <th className="px-4 py-2.5 text-right">SR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {activeInn.batting.map((b) => (
                <tr key={b.playerId} className="hover:bg-slate-800/30 transition-colors">
                  <td className="px-4 py-2.5">
                    <p className="font-medium text-white">
                      {b.name}
                      {b.isCaptain ? <span className="text-slate-400 text-[11px] ml-1">(c)</span> : null}
                      {b.isKeeper ? <span className="text-slate-400 text-[11px] ml-1">(wk)</span> : null}
                      {!b.isOut ? <span className="text-emerald-400 ml-0.5">*</span> : null}
                    </p>
                    <p className="sm:hidden text-[11px] text-slate-400 mt-0.5">{b.dismissal}</p>
                  </td>
                  <td className="px-4 py-2.5 hidden sm:table-cell text-xs text-slate-400">
                    {b.dismissal}
                  </td>
                  <td className="px-3 py-2.5 text-right font-semibold text-white tabular-nums">
                    {b.runs}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-300 tabular-nums">{b.balls}</td>
                  <td className="px-3 py-2.5 text-right text-slate-300 tabular-nums">{b.fours}</td>
                  <td className="px-3 py-2.5 text-right text-slate-300 tabular-nums">{b.sixes}</td>
                  <td className="px-4 py-2.5 text-right text-slate-300 tabular-nums">
                    {b.strikeRate}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Extras & Total footer */}
        <div className="px-4 sm:px-5 py-3 bg-slate-900/60 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
          <span className="text-slate-300">
            Extras:{" "}
            <strong className="text-white tabular-nums">{extras.total}</strong>
            {extrasParts.length > 0 ? (
              <span className="text-slate-400"> ({extrasParts.join(", ")})</span>
            ) : null}
          </span>
          <span className="text-slate-300 tabular-nums">
            Total:{" "}
            <strong className="text-white">
              {activeInn.runs}/{activeInn.wickets}
            </strong>{" "}
            <span className="text-slate-400">
              ({activeInn.overs} overs, RR {activeInn.runRate})
            </span>
          </span>
        </div>
      </div>

      {/* Bowling Table */}
      <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
        <div className="px-5 py-3 bg-slate-900/80 border-b border-slate-800">
          <h3 className="text-sm font-semibold text-white">
            {activeInn.bowlingTeam?.name || `Innings ${activeInn.innings}`} — Bowling
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs sm:text-sm text-left">
            <thead className="bg-slate-900/50 text-[11px] font-semibold text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-2.5">Bowler</th>
                <th className="px-3 py-2.5 text-right">O</th>
                <th className="px-3 py-2.5 text-right">M</th>
                <th className="px-3 py-2.5 text-right">R</th>
                <th className="px-3 py-2.5 text-right">W</th>
                <th className="px-3 py-2.5 text-right">ECON</th>
                <th className="px-3 py-2.5 text-right">WD</th>
                <th className="px-4 py-2.5 text-right">NB</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {activeInn.bowling.map((bw) => (
                <tr key={bw.playerId} className="hover:bg-slate-800/30 transition-colors">
                  <td className="px-4 py-2.5 font-medium text-white">{bw.name}</td>
                  <td className="px-3 py-2.5 text-right text-slate-300 tabular-nums">{bw.overs}</td>
                  <td className="px-3 py-2.5 text-right text-slate-300 tabular-nums">{bw.maidens}</td>
                  <td className="px-3 py-2.5 text-right text-slate-300 tabular-nums">{bw.runs}</td>
                  <td className="px-3 py-2.5 text-right font-semibold text-emerald-400 tabular-nums">
                    {bw.wickets}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-300 tabular-nums">
                    {bw.economy}
                  </td>
                  <td className="px-3 py-2.5 text-right text-slate-400 tabular-nums">{bw.wides}</td>
                  <td className="px-4 py-2.5 text-right text-slate-400 tabular-nums">{bw.noBalls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Fall of Wickets & Partnerships */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[#111827] border border-slate-800 p-5">
          <h3 className="text-sm font-semibold text-white mb-3">
            Fall of Wickets
          </h3>
          {activeInn.fallOfWickets.length === 0 ? (
            <p className="text-xs text-slate-400">No wickets have fallen in this innings.</p>
          ) : (
            <div className="space-y-2">
              {activeInn.fallOfWickets.map((item) => (
                <div
                  key={item.seq}
                  className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/80 border border-slate-800 px-3 py-2 text-xs"
                >
                  <span className="text-slate-200 truncate">
                    <strong className="text-red-300 tabular-nums mr-2">
                      {item.score}-{item.wicket}
                    </strong>
                    {item.playerName || "Batter"}
                    {item.wicketType ? (
                      <span className="text-slate-400 ml-1.5">
                        ({item.wicketType.toLowerCase().replace("_", " ")})
                      </span>
                    ) : null}
                  </span>
                  <span className="text-slate-400 tabular-nums shrink-0">{item.over} ov</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl bg-[#111827] border border-slate-800 p-5">
          <h3 className="text-sm font-semibold text-white mb-3">
            Partnerships
          </h3>
          {activeInn.partnerships.length === 0 ? (
            <p className="text-xs text-slate-400">No partnerships recorded yet.</p>
          ) : (
            <div className="space-y-2">
              {activeInn.partnerships.map((p) => (
                <div
                  key={p.wicketNumber}
                  className="flex items-center justify-between gap-2 rounded-lg bg-slate-900/80 border border-slate-800 px-3 py-2 text-xs"
                >
                  <div className="min-w-0 truncate">
                    <span className="text-slate-400 mr-2">Wkt {p.wicketNumber}</span>
                    <span className="text-slate-200 font-medium">
                      {p.batter1 && p.batter2
                        ? `${p.batter1} & ${p.batter2}`
                        : p.batter1 || p.batter2 || "Partnership"}
                    </span>
                    {p.unbroken ? (
                      <span className="text-emerald-400 ml-1.5">(not out)</span>
                    ) : null}
                  </div>
                  <span className="font-semibold text-white tabular-nums shrink-0">
                    {p.runs} <span className="text-slate-400 font-normal">({p.legalBalls}b)</span>
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
