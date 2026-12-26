import { useEffect, useMemo, useRef, useState } from "react";
import AuthModal from "./components/AuthModal.jsx";
import MatchCharts from "./components/MatchCharts.jsx";
import {
  computeFallOfWickets,
  computeInningsStats,
  computeOverByOverSeries,
  getAvailableInnings,
  getBallBadge,
  groupByOver,
} from "./utils/cricket.js";

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000";
const WS_BASE = API_BASE.replace(/^http/, "ws");
const MATCH_ID = "demo";

export default function App() {
  const [navSection, setNavSection] = useState("Live Matches");
  const [activeTab, setActiveTab] = useState("Summary");
  const [searchQuery, setSearchQuery] = useState("");
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [balls, setBalls] = useState([]);
  const [wsStatus, setWsStatus] = useState("connecting");
  const [token, setToken] = useState(() => localStorage.getItem("kb_token") || "");
  const [user, setUser] = useState(() => {
    try {
      const raw = localStorage.getItem("kb_user");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });

  // Features state
  const [leaderboard, setLeaderboard] = useState([]);
  const [predStatus, setPredStatus] = useState("");
  const [predLoading, setPredLoading] = useState(false);

  const [chatMsgs, setChatMsgs] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [chatError, setChatError] = useState("");

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [asking, setAsking] = useState(false);

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const reconnectTimer = useRef(null);

  const currentStats = useMemo(() => computeInningsStats(balls), [balls]);
  const inningsList = useMemo(() => getAvailableInnings(balls), [balls]);
  const overGroups = useMemo(() => groupByOver(balls), [balls]);
  const fow = useMemo(
    () => computeFallOfWickets(balls, currentStats.innings),
    [balls, currentStats.innings]
  );
  const overSeries = useMemo(
    () => computeOverByOverSeries(balls, currentStats.innings),
    [balls, currentStats.innings]
  );

  const battingTeam = currentStats.innings % 2 === 1 ? "IND" : "AUS";
  const bowlingTeam = battingTeam === "IND" ? "AUS" : "IND";
  const nextPredictOver = currentStats.currentOver + 1;

  const filteredOverGroups = useMemo(() => {
    if (!searchQuery.trim()) return overGroups;
    const q = searchQuery.toLowerCase();
    return overGroups
      .map((ov) => ({
        ...ov,
        balls: ov.balls.filter((b) => {
          const text = `over ${b.over}.${b.ball} seq ${b.seq} ${b.wickets > 0 ? "wicket" : ""} ${
            b.extras > 0 ? "extra" : ""
          } ${b.runs} runs`;
          return text.includes(q);
        }),
      }))
      .filter((ov) => ov.balls.length > 0);
  }, [overGroups, searchQuery]);

  const loadLeaderboard = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/matches/${MATCH_ID}/leaderboard`);
      const data = await res.json();
      if (data.leaderboard) setLeaderboard(data.leaderboard);
    } catch {}
  };

  const loadChat = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/matches/${MATCH_ID}/chat`);
      const data = await res.json();
      if (data.messages) setChatMsgs(data.messages);
    } catch {}
  };

  useEffect(() => {
    loadLeaderboard();
    loadChat();
  }, []);

  useEffect(() => {
    let closedByUser = false;

    const connect = () => {
      setWsStatus("connecting");
      const url = `${WS_BASE}/ws?matchId=${MATCH_ID}&since=${lastSeqRef.current}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => setWsStatus("live");

      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.type === "ball") {
            setBalls((prev) => {
              if (prev.some((b) => b.seq === data.seq)) return prev;
              if (data.seq > lastSeqRef.current) lastSeqRef.current = data.seq;
              return [...prev, data].sort((a, b) => a.seq - b.seq);
            });
          } else if (data.type === "chat" && data.message) {
            setChatMsgs((prev) => [...prev, data.message]);
          } else if (data.type === "leaderboard_update") {
            loadLeaderboard();
          }
        } catch {}
      };

      ws.onclose = () => {
        if (closedByUser) return;
        setWsStatus("reconnecting");
        reconnectTimer.current = setTimeout(connect, 2000);
      };

      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      closedByUser = true;
      clearTimeout(reconnectTimer.current);
      if (wsRef.current) wsRef.current.close();
    };
  }, []);

  const handleAuthSuccess = (newToken, newUser) => {
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem("kb_token", newToken);
    localStorage.setItem("kb_user", JSON.stringify(newUser));
  };

  const logout = () => {
    setToken("");
    setUser(null);
    localStorage.removeItem("kb_token");
    localStorage.removeItem("kb_user");
  };

  const submitPrediction = async (bucket) => {
    setPredStatus("");
    if (!token) {
      setAuthModalOpen(true);
      return;
    }
    setPredLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/matches/${MATCH_ID}/predictions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          innings: currentStats.innings,
          over: nextPredictOver,
          bucket,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredStatus(data.error || "Prediction rejected");
        return;
      }
      setPredStatus(`Locked in "${bucket}" runs for Over ${nextPredictOver + 1}.`);
    } catch {
      setPredStatus("Network error while submitting prediction.");
    } finally {
      setPredLoading(false);
    }
  };

  const sendChat = async (e) => {
    e.preventDefault();
    setChatError("");
    if (!chatInput.trim()) return;
    if (!token) {
      setAuthModalOpen(true);
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/matches/${MATCH_ID}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: chatInput.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setChatError(data.error || "Message blocked by moderation");
        return;
      }
      setChatInput("");
    } catch {
      setChatError("Network error sending message.");
    }
  };

  const askMatch = async (e) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    setAnswer("");
    try {
      const res = await fetch(`${API_BASE}/api/matches/${MATCH_ID}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: question.trim() }),
      });
      const data = await res.json();
      setAnswer(data.answer || data.error || "No grounded answer returned.");
    } catch {
      setAnswer("Could not connect to AI assistant endpoint.");
    } finally {
      setAsking(false);
    }
  };

  const mainTabs = ["Summary", "Scorecard", "Commentary", "Statistics", "Predictions", "Chat"];
  const navItems = ["Home", "Live Matches", "Upcoming", "Results", "Rankings"];

  return (
    <div className="min-h-screen bg-[#080d18] text-slate-100 flex flex-col">
      {/* Top Broadcast Navigation */}
      <header className="sticky top-0 z-30 bg-[#0b1222]/95 backdrop-blur border-b border-slate-800">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6">
            <button
              onClick={() => {
                setNavSection("Live Matches");
                setActiveTab("Summary");
              }}
              className="flex items-center gap-2.5"
            >
              <span className="w-9 h-9 rounded-xl bg-emerald-500 text-slate-950 font-black flex items-center justify-center text-sm shadow-lg shadow-emerald-500/20">
                KB
              </span>
              <div className="text-left leading-none">
                <span className="text-lg font-extrabold tracking-tight text-white">
                  Krikbuzz <span className="text-emerald-400">Live</span>
                </span>
                <p className="text-[10px] uppercase tracking-widest text-slate-400 mt-0.5">
                  Match Centre
                </p>
              </div>
            </button>

            <nav className="hidden lg:flex items-center gap-1" aria-label="Primary navigation">
              {navItems.map((item) => (
                <button
                  key={item}
                  onClick={() => setNavSection(item)}
                  className={`px-3.5 py-2 rounded-lg text-sm font-medium transition ${
                    navSection === item
                      ? "bg-slate-800/90 text-emerald-400"
                      : "text-slate-300 hover:text-white hover:bg-slate-800/50"
                  }`}
                >
                  {item}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (e.target.value.trim()) setActiveTab("Commentary");
              }}
              placeholder="Search overs, wickets..."
              className="hidden sm:block w-52 lg:w-64 rounded-xl bg-slate-900 border border-slate-700/80 px-3.5 py-2 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-emerald-500 transition"
            />
            {user ? (
              <div className="flex items-center gap-2">
                <span className="hidden sm:inline text-xs font-semibold text-slate-200 bg-slate-800/90 px-3 py-2 rounded-xl border border-slate-700">
                  {user.name}
                </span>
                <button
                  onClick={logout}
                  className="text-xs font-semibold px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition"
                >
                  Logout
                </button>
              </div>
            ) : (
              <button
                onClick={() => setAuthModalOpen(true)}
                className="text-sm font-bold px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 transition shadow-sm"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Fixture Ticker Bar */}
      <div className="bg-[#0e1628] border-b border-slate-800/80">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-bold tracking-wider ${
                wsStatus === "live"
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                  : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  wsStatus === "live" ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
                }`}
              />
              {wsStatus === "live" ? "LIVE" : wsStatus.toUpperCase()}
            </span>
            <span className="font-bold text-white">IND vs AUS</span>
            <span className="text-slate-400">· Demo T20 International · Stream ID: {MATCH_ID}</span>
          </div>
          <span className="text-slate-400 font-mono">
            Seq #{lastSeqRef.current} · Inn {currentStats.innings}
          </span>
        </div>
      </div>

      {/* Main Desktop-First Widescreen Layout */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 lg:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT MAIN COLUMN */}
        <div className="lg:col-span-8 xl:col-span-8 space-y-5">
          {/* HERO LIVE SCOREBOARD */}
          <section
            aria-live="polite"
            className="rounded-2xl bg-gradient-to-br from-[#13203b] via-[#101a30] to-[#0c1425] border border-slate-700/70 p-6 shadow-2xl"
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
              <div className="space-y-2">
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold">
                    {battingTeam}
                  </span>
                  <span className="text-xs uppercase tracking-wider text-slate-400 font-semibold">
                    Batting · Innings {currentStats.innings}
                  </span>
                  <span className="text-slate-600">•</span>
                  <span className="text-xs text-slate-400 font-medium">
                    vs <strong className="text-slate-200">{bowlingTeam}</strong> (Bowling)
                  </span>
                </div>

                <div className="flex items-baseline gap-4">
                  <span className="text-5xl sm:text-6xl font-black tracking-tight tabular-nums text-white">
                    {currentStats.runs}/{currentStats.wickets}
                  </span>
                  <span className="text-xl font-semibold text-slate-400 tabular-nums">
                    ({currentStats.overs} ov)
                  </span>
                </div>

                <p className="text-xs text-slate-400">
                  {currentStats.legalBalls} legal deliveries recorded · Live WebSocket sync
                </p>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-2 gap-3 md:w-64">
                <div className="rounded-xl bg-slate-900/70 border border-slate-800 px-3.5 py-2.5">
                  <p className="text-[11px] uppercase tracking-wider text-slate-400">Run Rate</p>
                  <p className="text-2xl font-extrabold text-emerald-400 tabular-nums">
                    {currentStats.runRate}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-900/70 border border-slate-800 px-3.5 py-2.5">
                  <p className="text-[11px] uppercase tracking-wider text-slate-400">Extras</p>
                  <p className="text-2xl font-extrabold text-white tabular-nums">
                    {currentStats.extras}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-900/70 border border-slate-800 px-3.5 py-2.5">
                  <p className="text-[11px] uppercase tracking-wider text-slate-400">4s / 6s</p>
                  <p className="text-xl font-bold text-white tabular-nums">
                    {currentStats.fours} / {currentStats.sixes}
                  </p>
                </div>
                <div className="rounded-xl bg-slate-900/70 border border-slate-800 px-3.5 py-2.5">
                  <p className="text-[11px] uppercase tracking-wider text-slate-400">Dot Balls</p>
                  <p className="text-xl font-bold text-slate-200 tabular-nums">
                    {currentStats.dots}
                  </p>
                </div>
              </div>
            </div>

            {/* Recent Deliveries Strip */}
            <div className="mt-5 pt-4 border-t border-slate-700/60 flex items-center gap-2 overflow-x-auto">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 shrink-0 mr-2">
                Recent
              </span>
              {balls.length === 0 ? (
                <span className="text-xs text-slate-500">Connecting to live ball stream...</span>
              ) : (
                balls.slice(-12).map((b) => {
                  const badge = getBallBadge(b);
                  return (
                    <span
                      key={b.seq}
                      title={`Over ${b.over}.${b.ball} (Seq #${b.seq})`}
                      className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold ring-1 shrink-0 transition hover:scale-110 ${badge.cls}`}
                    >
                      {badge.label}
                    </span>
                  );
                })
              )}
            </div>
          </section>

          {/* MATCH CENTRE TABS */}
          <div className="border-b border-slate-800 flex items-center gap-1 overflow-x-auto">
            {mainTabs.map((t) => (
              <button
                key={t}
                onClick={() => setActiveTab(t)}
                className={`px-4 py-3 text-sm font-semibold border-b-2 transition whitespace-nowrap ${
                  activeTab === t
                    ? "border-emerald-400 text-emerald-400"
                    : "border-transparent text-slate-400 hover:text-white"
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          {/* SUMMARY TAB */}
          {activeTab === "Summary" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">
                    Current Innings Snapshot
                  </h3>
                  <div className="grid grid-cols-3 gap-3 text-center">
                    <div className="rounded-xl bg-slate-900 border border-slate-800 p-3">
                      <p className="text-xl font-extrabold text-white">{currentStats.dots}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">Dots</p>
                    </div>
                    <div className="rounded-xl bg-slate-900 border border-slate-800 p-3">
                      <p className="text-xl font-extrabold text-emerald-400">{currentStats.fours}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">Fours</p>
                    </div>
                    <div className="rounded-xl bg-slate-900 border border-slate-800 p-3">
                      <p className="text-xl font-extrabold text-violet-400">{currentStats.sixes}</p>
                      <p className="text-[11px] text-slate-400 mt-0.5">Sixes</p>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5 flex flex-col justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2">
                    Stream & Player Data Note
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    Every score, wicket, over, and run-rate figure on this screen is computed live
                    from persisted PostgreSQL deliveries. Individual batter and bowler names are
                    intentionally omitted because the demo stream does not assign player IDs.
                  </p>
                </div>
              </div>

              {/* Latest Overs */}
              <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold text-white">Recent Overs</h3>
                  <button
                    onClick={() => setActiveTab("Commentary")}
                    className="text-xs font-semibold text-emerald-400 hover:underline"
                  >
                    View full timeline →
                  </button>
                </div>
                {overGroups.length === 0 ? (
                  <p className="text-sm text-slate-500 py-4">Waiting for deliveries...</p>
                ) : (
                  <div className="space-y-2.5">
                    {overGroups.slice(0, 5).map((ov) => (
                      <div
                        key={ov.key}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-900/90 border border-slate-800 px-4 py-3 hover:border-slate-700 transition"
                      >
                        <div className="flex items-center gap-4">
                          <span className="text-xs font-bold text-slate-200 w-16">
                            Over {ov.over + 1}
                          </span>
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {ov.balls.map((b) => {
                              const badge = getBallBadge(b);
                              return (
                                <span
                                  key={b.seq}
                                  className={`w-6 h-6 rounded-full text-[11px] font-bold flex items-center justify-center ring-1 ${badge.cls}`}
                                >
                                  {badge.label}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                        <span className="text-xs font-bold text-emerald-400">
                          {ov.runs} run{ov.runs === 1 ? "" : "s"} · {ov.wickets} wkt
                          {ov.wickets === 1 ? "" : "s"}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* SCORECARD TAB */}
          {activeTab === "Scorecard" && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-[#111827] border border-slate-800 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-800">
                  <h3 className="text-sm font-bold text-white">Innings Scorecard</h3>
                </div>
                {inningsList.length === 0 ? (
                  <p className="p-6 text-sm text-slate-500">No innings recorded yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead className="bg-slate-900 text-[11px] uppercase tracking-wider text-slate-400">
                        <tr>
                          <th className="px-5 py-3">Innings</th>
                          <th className="px-5 py-3">Team</th>
                          <th className="px-5 py-3">Total</th>
                          <th className="px-5 py-3">Overs</th>
                          <th className="px-5 py-3">Run Rate</th>
                          <th className="px-5 py-3">Extras</th>
                          <th className="px-5 py-3">4s / 6s</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/80">
                        {inningsList.map((inn) => {
                          const st = computeInningsStats(balls, inn);
                          const team = inn % 2 === 1 ? "IND" : "AUS";
                          return (
                            <tr key={inn} className="hover:bg-slate-800/40 transition">
                              <td className="px-5 py-3.5 font-medium text-slate-300">#{inn}</td>
                              <td className="px-5 py-3.5 font-bold text-white">{team}</td>
                              <td className="px-5 py-3.5 font-extrabold text-emerald-400 tabular-nums">
                                {st.runs}/{st.wickets}
                              </td>
                              <td className="px-5 py-3.5 tabular-nums">{st.overs}</td>
                              <td className="px-5 py-3.5 tabular-nums">{st.runRate}</td>
                              <td className="px-5 py-3.5 tabular-nums">{st.extras}</td>
                              <td className="px-5 py-3.5 tabular-nums">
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

              {/* Fall of Wickets */}
              <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5">
                <h3 className="text-sm font-bold text-white mb-3">
                  Fall of Wickets (Innings {currentStats.innings})
                </h3>
                {fow.length === 0 ? (
                  <p className="text-xs text-slate-500">No wickets have fallen in this innings.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {fow.map((item) => (
                      <span
                        key={item.seq}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-red-500/10 border border-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-200"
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
          )}

          {/* COMMENTARY TAB */}
          {activeTab === "Commentary" && (
            <div className="space-y-4">
              {filteredOverGroups.length === 0 ? (
                <div className="rounded-2xl bg-[#111827] border border-slate-800 p-8 text-center text-sm text-slate-500">
                  No deliveries match your search filter.
                </div>
              ) : (
                filteredOverGroups.map((ov) => (
                  <div
                    key={ov.key}
                    className="rounded-2xl bg-[#111827] border border-slate-800 overflow-hidden"
                  >
                    <div className="bg-slate-900 px-5 py-2.5 flex items-center justify-between border-b border-slate-800">
                      <span className="text-xs font-bold uppercase tracking-wider text-emerald-400">
                        End of Over {ov.over + 1} · Innings {ov.innings}
                      </span>
                      <span className="text-xs font-semibold text-slate-300">
                        {ov.runs} runs · {ov.wickets} wkt{ov.wickets === 1 ? "" : "s"}
                      </span>
                    </div>
                    <div className="divide-y divide-slate-800/70">
                      {[...ov.balls].reverse().map((b) => {
                        const badge = getBallBadge(b);
                        return (
                          <div
                            key={b.seq}
                            className={`px-5 py-3 flex items-center justify-between gap-3 ${
                              b.wickets > 0 ? "bg-red-500/5" : b.runs >= 4 ? "bg-emerald-500/5" : ""
                            }`}
                          >
                            <div className="flex items-center gap-3.5">
                              <span className="text-xs font-mono text-slate-400 w-9">
                                {b.over}.{b.ball}
                              </span>
                              <span
                                className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ring-1 shrink-0 ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                              <div>
                                <p className="text-sm font-medium text-white">
                                  {b.wickets > 0
                                    ? "WICKET! Breakthrough delivery."
                                    : b.extras > 0
                                    ? `Extra delivery (+${b.extras} run${b.extras > 1 ? "s" : ""}).`
                                    : b.runs === 6
                                    ? "SIX! Launched cleanly over the rope."
                                    : b.runs === 4
                                    ? "FOUR! Driven neatly to the boundary."
                                    : b.runs === 0
                                    ? "Dot ball — tight line and length."
                                    : `${b.runs} run${b.runs > 1 ? "s" : ""} added to the total.`}
                                </p>
                                <p className="text-[11px] text-slate-500">Seq #{b.seq}</p>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* STATISTICS TAB */}
          {activeTab === "Statistics" && (
            <div className="space-y-4">
              <MatchCharts series={overSeries} />
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                {[
                  { label: "Total Deliveries", value: balls.length },
                  { label: "Legal Balls (Inn)", value: currentStats.legalBalls },
                  { label: "Boundary %", value: currentStats.legalBalls ? `${Math.round(((currentStats.fours + currentStats.sixes) / currentStats.legalBalls) * 100)}%` : "0%" },
                  { label: "Extras Conceded", value: currentStats.extras },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-2xl bg-[#111827] border border-slate-800 p-4 text-center"
                  >
                    <p className="text-2xl font-black text-emerald-400 tabular-nums">
                      {stat.value}
                    </p>
                    <p className="text-xs text-slate-400 mt-1">{stat.label}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* PREDICTIONS TAB */}
          {activeTab === "Predictions" && (
            <div className="rounded-2xl bg-[#111827] border border-slate-800 p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-lg font-bold text-white">
                    Predict Over {nextPredictOver + 1} Runs
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    10 pts exact bucket · 3 pts adjacent bucket · Locks automatically when the over begins
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  OPEN
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  { bucket: "0-5", desc: "Tight bowling over" },
                  { bucket: "6-10", desc: "Steady rotation" },
                  { bucket: "11+", desc: "Big hitting over" },
                ].map((item) => (
                  <button
                    key={item.bucket}
                    disabled={predLoading}
                    onClick={() => submitPrediction(item.bucket)}
                    className="rounded-2xl bg-slate-900 border border-slate-700 hover:border-emerald-500 hover:bg-emerald-500/10 p-5 text-center transition disabled:opacity-60 group"
                  >
                    <p className="text-2xl font-black text-white group-hover:text-emerald-400">
                      {item.bucket}
                    </p>
                    <p className="text-xs text-slate-400 mt-1">{item.desc}</p>
                  </button>
                ))}
              </div>

              {predStatus && (
                <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-4 py-2.5 text-xs font-medium text-emerald-300">
                  {predStatus}
                </div>
              )}
            </div>
          )}

          {/* CHAT TAB */}
          {activeTab === "Chat" && (
            <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">Live Fan Chat</h3>
                <span className="text-[11px] text-slate-400">Moderated · 5 msgs / 10s</span>
              </div>
              <div className="h-80 overflow-y-auto space-y-2.5 pr-1">
                {chatMsgs.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-sm text-slate-500">
                    No messages yet. Cheer for your team!
                  </div>
                ) : (
                  chatMsgs.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-xl bg-slate-900 border border-slate-800/80 px-3.5 py-2.5 text-sm"
                    >
                      <span className="font-bold text-emerald-400 mr-2">
                        {m.user?.name || "Fan"}
                      </span>
                      <span className="text-slate-200">{m.text}</span>
                    </div>
                  ))
                )}
              </div>
              <form onSubmit={sendChat} className="flex gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder={user ? "Share your take..." : "Sign in to chat..."}
                  className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="submit"
                  className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-5 text-sm transition"
                >
                  Send
                </button>
              </form>
              {chatError && <p className="text-xs text-red-400">{chatError}</p>}
            </div>
          )}
        </div>

        {/* RIGHT SIDEBAR */}
        <aside className="lg:col-span-4 xl:col-span-4 space-y-5">
          {/* AI Match Assistant */}
          <section className="rounded-2xl bg-gradient-to-b from-[#131d33] to-[#101829] border border-slate-700/70 p-5 space-y-3 shadow-lg">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                AI Match Assistant
              </h3>
              <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Grounded
              </span>
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Ask questions answered strictly from live PostgreSQL match stats (score, wickets, run
              rate, last 6 balls).
            </p>
            <form onSubmit={askMatch} className="flex gap-2">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="e.g. What is the current run rate?"
                className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3.5 py-2 text-sm text-white focus:outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={asking}
                className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-4 text-sm transition disabled:opacity-60"
              >
                {asking ? "..." : "Ask"}
              </button>
            </form>
            {answer && (
              <div className="rounded-xl bg-slate-900/90 border border-slate-700 p-3.5 text-xs leading-relaxed text-slate-200">
                {answer}
              </div>
            )}
          </section>

          {/* Match Info */}
          <section className="rounded-2xl bg-[#111827] border border-slate-800 p-5 text-xs space-y-2.5">
            <h3 className="text-sm font-bold text-white mb-2">Match Information</h3>
            {[
              ["Fixture", "IND vs AUS"],
              ["Format", "T20 Demo Match"],
              ["Sync Status", wsStatus.toUpperCase()],
              ["Current Innings", `#${currentStats.innings}`],
              ["Match ID", MATCH_ID],
            ].map(([label, val], idx, arr) => (
              <div
                key={label}
                className={`flex justify-between py-1.5 ${
                  idx < arr.length - 1 ? "border-b border-slate-800/80" : ""
                }`}
              >
                <span className="text-slate-400">{label}</span>
                <span
                  className={`font-semibold ${
                    label === "Sync Status" ? "text-emerald-400" : "text-white"
                  }`}
                >
                  {val}
                </span>
              </div>
            ))}
          </section>

          {/* Leaderboard */}
          <section className="rounded-2xl bg-[#111827] border border-slate-800 p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold text-white">Prediction Leaderboard</h3>
              <button
                onClick={loadLeaderboard}
                className="text-xs font-medium text-emerald-400 hover:underline"
              >
                Refresh
              </button>
            </div>
            {leaderboard.length === 0 ? (
              <p className="text-xs text-slate-500">
                No scored predictions yet. Lock in the next over in the Predictions tab!
              </p>
            ) : (
              <ul className="space-y-2">
                {leaderboard.slice(0, 8).map((row) => (
                  <li
                    key={row.userId}
                    className="flex items-center justify-between rounded-xl bg-slate-900 border border-slate-800/80 px-3.5 py-2.5 text-xs"
                  >
                    <span className="font-semibold text-slate-200 flex items-center gap-2">
                      <span
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
                          row.rank === 1
                            ? "bg-amber-400 text-slate-950"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {row.rank}
                      </span>
                      {row.name}
                    </span>
                    <span className="font-bold text-emerald-400">{row.points} pts</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-800 bg-[#0b1222] py-4 mt-8">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>© 2026 Krikbuzz Live · Live Cricket Match Centre</span>
          <span>WebSocket Replay · Neon PostgreSQL · Grounded Gemini AI</span>
        </div>
      </footer>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        apiBase={API_BASE}
        onSuccess={handleAuthSuccess}
      />
    </div>
  );
}
