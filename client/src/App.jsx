import { useEffect, useMemo, useRef, useState } from "react";
import AuthModal from "./components/AuthModal.jsx";
import CreaseCard from "./components/CreaseCard.jsx";
import MatchCharts from "./components/MatchCharts.jsx";
import ScorecardPanel from "./components/ScorecardPanel.jsx";
import {
  computeFallOfWickets,
  computeInningsStats,
  computeMatchResult,
  computeOverByOverSeries,
  computePartnership,
  computeTargetStats,
  getActiveT20ViewBalls,
  getAvailableInnings,
  getBallBadge,
  groupByOver,
  isLegacyCorruptedMatch,
} from "./utils/cricket.js";

const API_BASE = import.meta.env.VITE_API_URL || "http://localhost:5000";
const WS_BASE = API_BASE.replace(/^http/, "ws");
const DEFAULT_MATCH_ID = "demo";

const MAX_OVERS_PER_INNINGS = 20;
const MAX_LEGAL_BALLS_PER_INNINGS = MAX_OVERS_PER_INNINGS * 6;
const MAX_WICKETS_PER_INNINGS = 10;

function getClientMatchCompletion(balls, backendStatus = "") {
  const inn1Balls = balls.filter((b) => b.innings === 1);
  const inn2Balls = balls.filter((b) => b.innings === 2);
  const inn1 = computeInningsStats(balls, 1);
  const inn2 = computeInningsStats(balls, 2);

  const inn1Complete =
    inn1.legalBalls >= MAX_LEGAL_BALLS_PER_INNINGS ||
    inn1.wickets >= MAX_WICKETS_PER_INNINGS;
  const inn2Started = inn2Balls.length > 0;
  const chaseReached = inn2Started && inn2.runs > inn1.runs;
  const inn2Complete =
    chaseReached ||
    inn2.legalBalls >= MAX_LEGAL_BALLS_PER_INNINGS ||
    inn2.wickets >= MAX_WICKETS_PER_INNINGS;
  const matchComplete = backendStatus === "COMPLETED" || inn2Complete;

  return {
    inn1,
    inn2,
    inn1Balls,
    inn2Balls,
    inn1Complete,
    inn2Started,
    inn2Complete,
    chaseReached,
    matchComplete,
  };
}

const UPCOMING_FIXTURES = [
  {
    id: "ind-sa-t20",
    title: "IND vs SA — 1st T20I",
    venue: "M. Chinnaswamy Stadium, Bengaluru",
    time: "Today · 19:30 IST",
    tag: "Intl",
  },
  {
    id: "aus-eng-odi",
    title: "AUS vs ENG — ODI Series Opener",
    venue: "MCG, Melbourne",
    time: "Tomorrow · 09:00 IST",
    tag: "ODI",
  },
  {
    id: "nz-pak-t20",
    title: "NZ vs PAK — Super Smash Showcase",
    venue: "Eden Park, Auckland",
    time: "Dec 27 · 11:40 IST",
    tag: "T20",
  },
];

const COMPLETED_RESULTS = [
  {
    id: "ind-aus-prev",
    title: "IND vs AUS — Warmup T20",
    summary: "IND 186/5 (20.0) def. AUS 179/8 (20.0)",
    margin: "Won by 7 runs",
  },
  {
    id: "ind-nz-t20",
    title: "IND vs NZ — 3rd T20I",
    summary: "NZ 162/7 (20.0) lost to IND 165/3 (17.4)",
    margin: "Won by 7 wickets",
  },
];

const AI_QUICK_PROMPTS = [
  "What is the current run rate?",
  "Summarize the last 6 balls",
  "Who is the top scorer in this match?",
];

export default function App() {
  const [navSection, setNavSection] = useState("Live Matches");
  const [activeTab, setActiveTab] = useState("Summary");
  const [searchQuery, setSearchQuery] = useState("");
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [matches, setMatches] = useState([]);
  const [selectedMatchId, setSelectedMatchId] = useState(DEFAULT_MATCH_ID);
  const [selectedInnings, setSelectedInnings] = useState(null);
  const [matchesLoading, setMatchesLoading] = useState(true);
  const [matchesError, setMatchesError] = useState("");
  const [scorecard, setScorecard] = useState(null);
  const [scorecardLoading, setScorecardLoading] = useState(false);
  const [scorecardError, setScorecardError] = useState("");
  const [balls, setBalls] = useState([]);
  const [matchStatus, setMatchStatus] = useState("");
  const [wsStatus, setWsStatus] = useState("connecting");
  const [token, setToken] = useState(() => localStorage.getItem("kb_token") || "");
  const [user, setUser] = useState(null);
  const [authStatus, setAuthStatus] = useState(() =>
    localStorage.getItem("kb_token") ? "checking" : "unauthenticated"
  );
  const [authCheckError, setAuthCheckError] = useState("");

  // Features state
  const [leaderboard, setLeaderboard] = useState([]);
  const [leaderboardLoading, setLeaderboardLoading] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState("");
  const [predStatus, setPredStatus] = useState("");
  const [predError, setPredError] = useState(false);
  const [predLoading, setPredLoading] = useState(false);

  const [chatMsgs, setChatMsgs] = useState([]);
  const [chatLoading, setChatLoading] = useState(true);
  const [chatLoadError, setChatLoadError] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [chatSending, setChatSending] = useState(false);
  const [chatError, setChatError] = useState("");

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [askError, setAskError] = useState("");
  const [asking, setAsking] = useState(false);

  const lastSeqRef = useRef(0);
  const wsRef = useRef(null);
  const reconnectTimer = useRef(null);
  const authAbortRef = useRef(null);
  const authCheckInFlightRef = useRef(false);
  const predInFlightRef = useRef(false);
  const chatSendInFlightRef = useRef(false);
  const hasAutoSelectedMatchRef = useRef(false);
  const scorecardAbortRef = useRef(null);
  const scorecardRefreshTimerRef = useRef(null);

  const clearSession = () => {
    if (authAbortRef.current) {
      authAbortRef.current.abort();
      authAbortRef.current = null;
    }
    authCheckInFlightRef.current = false;
    localStorage.removeItem("kb_token");
    localStorage.removeItem("kb_user");
    setToken("");
    setUser(null);
    setAuthCheckError("");
    setAuthStatus("unauthenticated");
  };

  const validateStoredSession = async () => {
    const storedToken = localStorage.getItem("kb_token") || "";
    if (!storedToken) {
      clearSession();
      return;
    }

    if (authCheckInFlightRef.current) return;
    authCheckInFlightRef.current = true;

    const controller = new AbortController();
    authAbortRef.current = controller;

    setAuthStatus("checking");
    setAuthCheckError("");

    try {
      const res = await fetch(`${API_BASE}/api/auth/me`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${storedToken}`,
        },
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;

      if (res.status === 401 || res.status === 403) {
        clearSession();
        return;
      }

      if (!res.ok) {
        setToken(storedToken);
        setUser(null);
        setAuthCheckError("Unable to verify your session right now. Please try again.");
        setAuthStatus("error");
        return;
      }

      const data = await res.json();
      if (controller.signal.aborted) return;

      if (!data?.user || typeof data.user !== "object") {
        setToken(storedToken);
        setUser(null);
        setAuthCheckError("Received an unexpected session response. Please try again.");
        setAuthStatus("error");
        return;
      }

      const verifiedUser = {
        id: data.user.id,
        name: data.user.name,
        email: data.user.email,
        role: data.user.role,
      };
      localStorage.setItem("kb_user", JSON.stringify(verifiedUser));
      setToken(storedToken);
      setUser(verifiedUser);
      setAuthCheckError("");
      setAuthStatus("authenticated");
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return;
      // Preserve stored token on network / temporary server failure
      setToken(storedToken);
      setUser(null);
      setAuthCheckError("Could not reach the server to verify your session.");
      setAuthStatus("error");
    } finally {
      if (authAbortRef.current === controller) {
        authAbortRef.current = null;
        authCheckInFlightRef.current = false;
      }
    }
  };

  const { viewBalls, demoCycle, isContinuousDemo } = useMemo(
    () => getActiveT20ViewBalls(balls, selectedMatchId),
    [balls, selectedMatchId]
  );

  const currentStats = useMemo(() => computeInningsStats(viewBalls), [viewBalls]);
  const inningsList = useMemo(() => getAvailableInnings(viewBalls), [viewBalls]);
  const activeViewInnings = useMemo(() => {
    if (selectedInnings !== null && inningsList.includes(selectedInnings)) {
      return selectedInnings;
    }
    return currentStats.innings;
  }, [selectedInnings, inningsList, currentStats.innings]);
  const viewStats = useMemo(
    () => computeInningsStats(viewBalls, activeViewInnings),
    [viewBalls, activeViewInnings]
  );
  const overGroups = useMemo(
    () => groupByOver(viewBalls, activeViewInnings),
    [viewBalls, activeViewInnings]
  );
  const fow = useMemo(
    () => computeFallOfWickets(viewBalls, activeViewInnings),
    [viewBalls, activeViewInnings]
  );
  const overSeries = useMemo(
    () => computeOverByOverSeries(viewBalls, activeViewInnings),
    [viewBalls, activeViewInnings]
  );
  const partnership = useMemo(
    () => computePartnership(viewBalls, activeViewInnings),
    [viewBalls, activeViewInnings]
  );
  const isLegacyMatch = useMemo(
    () => !isContinuousDemo && isLegacyCorruptedMatch(viewBalls),
    [isContinuousDemo, viewBalls]
  );
  const targetStats = useMemo(() => computeTargetStats(viewBalls), [viewBalls]);
  const matchResult = useMemo(
    () => computeMatchResult(viewBalls, matchStatus),
    [viewBalls, matchStatus]
  );

  const activeScorecardInnings = useMemo(() => {
    const list = scorecard?.innings || [];
    return list.find((i) => i.innings === activeViewInnings) || list.at(-1) || null;
  }, [scorecard, activeViewInnings]);

  const currentScorecardInnings = useMemo(() => {
    const list = scorecard?.innings || [];
    return list.find((i) => i.innings === currentStats.innings) || list.at(-1) || null;
  }, [scorecard, currentStats.innings]);

  const hasTeamMetadata = Boolean(scorecard?.match?.teamA && scorecard?.match?.teamB);
  const battingTeam = currentScorecardInnings?.battingTeam?.shortName || (currentStats.innings % 2 === 1 ? "IND" : "AUS");
  const bowlingTeam = currentScorecardInnings?.bowlingTeam?.shortName || (battingTeam === "IND" ? "AUS" : "IND");
  const battingTeamFull = currentScorecardInnings?.battingTeam?.name || battingTeam;
  const bowlingTeamFull = currentScorecardInnings?.bowlingTeam?.name || bowlingTeam;
  const displayTarget = scorecard?.target || targetStats;
  const displayResult = scorecard?.result || matchResult;

  const matchCompletion = useMemo(
    () => getClientMatchCompletion(viewBalls, matchStatus),
    [viewBalls, matchStatus]
  );

  const effectiveMatchStatus =
    isContinuousDemo && matchStatus === "LIVE"
      ? "LIVE"
      : matchCompletion.matchComplete
        ? "COMPLETED"
        : matchStatus || "LIVE";

  const predictionState = useMemo(() => {
    const targetInnings = currentStats.innings;
    const inningsBalls = targetInnings === 2 ? matchCompletion.inn2Balls : matchCompletion.inn1Balls;

    if (matchCompletion.matchComplete) {
      return {
        status: "match_completed",
        canPredict: false,
        innings: Math.min(2, targetInnings),
        over: null,
        badge: "MATCH COMPLETED",
        heading: "Predictions closed",
        description: matchCompletion.chaseReached
          ? "Target reached in Innings 2. No further over predictions are accepted."
          : "This match has ended. No further over predictions are accepted.",
      };
    }

    if (
      targetInnings === 1 &&
      (matchCompletion.inn1Complete || matchCompletion.inn2Started)
    ) {
      return {
        status: "innings_completed",
        canPredict: false,
        innings: targetInnings,
        over: null,
        badge: "INNINGS COMPLETED",
        heading: "Innings 1 completed",
        description:
          matchCompletion.inn1.wickets >= MAX_WICKETS_PER_INNINGS
            ? "All 10 wickets have fallen in Innings 1. Predictions will reopen when Innings 2 begins."
            : "All 20 overs of Innings 1 are complete. Predictions will reopen when Innings 2 begins.",
      };
    }

    if (inningsBalls.length === 0) {
      return {
        status: "open",
        canPredict: true,
        innings: targetInnings,
        over: 0,
        badge: "OPEN",
        heading: "Predict Over 1 Runs",
        description:
          "10 pts exact bucket · 3 pts adjacent bucket · Locks automatically when the over begins",
      };
    }

    const currentOver = Math.floor(currentStats.legalBalls / 6);
    const currentOverStarted = inningsBalls.some((b) => b.over >= currentOver);
    const targetOver = currentOverStarted ? currentOver + 1 : currentOver;

    if (targetOver >= MAX_OVERS_PER_INNINGS) {
      return {
        status: "locked",
        canPredict: false,
        innings: targetInnings,
        over: null,
        badge: "LOCKED",
        heading: `Over ${MAX_OVERS_PER_INNINGS} in progress`,
        description:
          "The final over of this innings has already started. No additional overs remain to predict.",
      };
    }

    const targetStarted = inningsBalls.some((b) => b.over >= targetOver);
    if (targetStarted) {
      return {
        status: "locked",
        canPredict: false,
        innings: targetInnings,
        over: targetOver,
        badge: "LOCKED",
        heading: `Over ${targetOver + 1} locked`,
        description: `Over ${targetOver + 1} has already started. Predictions are locked for this over.`,
      };
    }

    return {
      status: "open",
      canPredict: true,
      innings: targetInnings,
      over: targetOver,
      badge: "OPEN",
      heading: `Predict Over ${targetOver + 1} Runs`,
      description:
        "10 pts exact bucket · 3 pts adjacent bucket · Locks automatically when the over begins",
    };
  }, [matchCompletion, currentStats.innings, currentStats.legalBalls]);

  const filteredOverGroups = useMemo(() => {
    if (!searchQuery.trim()) return overGroups;
    const q = searchQuery.toLowerCase();
    return overGroups
      .map((ov) => ({
        ...ov,
        balls: ov.balls.filter((b) => {
          const text = `over ${b.over}.${b.ball} seq ${b.seq} ${b.wickets > 0 ? "wicket" : ""} ${b.extras > 0 ? "extra" : ""
            } ${b.runs} runs ${(b.commentary || "").toLowerCase()}`;
          return text.includes(q);
        }),
      }))
      .filter((ov) => ov.balls.length > 0);
  }, [overGroups, searchQuery]);

  const selectMatch = (matchId) => {
    if (!matchId || matchId === selectedMatchId) return;
    hasAutoSelectedMatchRef.current = true;
    lastSeqRef.current = 0;
    if (scorecardAbortRef.current) {
      scorecardAbortRef.current.abort();
      scorecardAbortRef.current = null;
    }
    clearTimeout(scorecardRefreshTimerRef.current);
    setSelectedMatchId(matchId);
    setSelectedInnings(null);
    setScorecard(null);
    setScorecardError("");
    setBalls([]);
    setMatchStatus("");
    setLeaderboard([]);
    setChatMsgs([]);
    setPredStatus("");
    setPredError(false);
    setChatError("");
    setAnswer("");
    setAskError("");
    const known = matches.find((m) => m.id === matchId);
    if (known?.status) setMatchStatus(known.status);
  };

  const loadScorecard = async (matchId = selectedMatchId, { silent = false } = {}) => {
    if (!matchId) return;
    if (scorecardAbortRef.current) {
      scorecardAbortRef.current.abort();
    }
    const controller = new AbortController();
    scorecardAbortRef.current = controller;

    if (!silent) {
      setScorecardLoading(true);
      setScorecardError("");
    }
    try {
      const res = await fetch(`${API_BASE}/api/matches/${encodeURIComponent(matchId)}/scorecard`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok) {
        if (!silent) setScorecardError(data.error || "Could not load match scorecard.");
        return;
      }
      if (!data?.match || data.match.id !== matchId) return;
      setScorecard(data);
      setScorecardError("");
      if (data.match.status) setMatchStatus(data.match.status);
    } catch (err) {
      if (err?.name === "AbortError" || controller.signal.aborted) return;
      if (!silent) {
        setScorecardError("Unable to reach the server to load the scorecard.");
      }
    } finally {
      if (scorecardAbortRef.current === controller) {
        scorecardAbortRef.current = null;
      }
      if (!silent) setScorecardLoading(false);
    }
  };

  const scheduleScorecardRefresh = (matchId) => {
    clearTimeout(scorecardRefreshTimerRef.current);
    scorecardRefreshTimerRef.current = setTimeout(() => {
      loadScorecard(matchId, { silent: true });
    }, 350);
  };

  const loadLeaderboard = async (matchId = selectedMatchId) => {
    setLeaderboardLoading(true);
    setLeaderboardError("");
    try {
      const res = await fetch(`${API_BASE}/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setLeaderboardError(data.error || "Could not load leaderboard standings.");
        return;
      }
      if (!Array.isArray(data.leaderboard)) {
        setLeaderboardError("Received an unexpected leaderboard response.");
        return;
      }
      setLeaderboard(data.leaderboard);
    } catch {
      setLeaderboardError("Unable to reach the server. Check your connection and try again.");
    } finally {
      setLeaderboardLoading(false);
    }
  };

  const loadChat = async (matchId = selectedMatchId) => {
    setChatLoading(true);
    setChatLoadError("");
    try {
      const res = await fetch(`${API_BASE}/api/matches/${encodeURIComponent(matchId)}/chat`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setChatLoadError(data.error || "Could not load chat history.");
        return;
      }
      if (!Array.isArray(data.messages)) {
        setChatLoadError("Received an unexpected chat history response.");
        return;
      }
      setChatMsgs(data.messages);
    } catch {
      setChatLoadError("Unable to load chat messages. Check your connection and try again.");
    } finally {
      setChatLoading(false);
    }
  };

  const loadMatchStatus = async (matchId = selectedMatchId) => {
    setMatchesLoading(true);
    setMatchesError("");
    try {
      const res = await fetch(`${API_BASE}/api/matches`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMatchesError(data.error || "Could not load match information.");
        return;
      }
      if (!Array.isArray(data.matches)) {
        setMatchesError("Received an unexpected match list response.");
        return;
      }
      setMatches(data.matches);
      if (!hasAutoSelectedMatchRef.current && data.matches.length > 0) {
        hasAutoSelectedMatchRef.current = true;
        const preferred =
          data.matches.find((m) => m.id === DEFAULT_MATCH_ID) ||
          data.matches.find((m) => m.status === "LIVE") ||
          data.matches[0];
        if (preferred?.status) setMatchStatus(preferred.status);
        if (preferred && preferred.id !== matchId) {
          lastSeqRef.current = 0;
          setBalls([]);
          setSelectedMatchId(preferred.id);
          return;
        }
      }
      const current = data.matches.find((m) => m.id === matchId);
      if (current?.status) setMatchStatus(current.status);
    } catch {
      setMatchesError("Unable to reach the server to refresh match data.");
    } finally {
      setMatchesLoading(false);
    }
  };

  useEffect(() => {
    loadMatchStatus(selectedMatchId);
  }, []);

  useEffect(() => {
    loadLeaderboard(selectedMatchId);
    loadChat(selectedMatchId);
    loadScorecard(selectedMatchId);
    return () => {
      if (scorecardAbortRef.current) {
        scorecardAbortRef.current.abort();
        scorecardAbortRef.current = null;
      }
      clearTimeout(scorecardRefreshTimerRef.current);
    };
  }, [selectedMatchId]);

  useEffect(() => {
    const storedToken = localStorage.getItem("kb_token") || "";
    if (!storedToken) {
      setToken("");
      setUser(null);
      setAuthCheckError("");
      setAuthStatus("unauthenticated");
      return;
    }

    validateStoredSession();

    return () => {
      if (authAbortRef.current) {
        authAbortRef.current.abort();
        authAbortRef.current = null;
      }
      authCheckInFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    let closedByUser = false;

    const connect = () => {
      setWsStatus("connecting");
      const url = `${WS_BASE}/ws?matchId=${encodeURIComponent(selectedMatchId)}&since=${lastSeqRef.current}`;
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => setWsStatus("live");

      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.type === "ball" && typeof data.seq === "number") {
            if (data.matchId && data.matchId !== selectedMatchId) return;
            if (data.seq > lastSeqRef.current) lastSeqRef.current = data.seq;
            setBalls((prev) => {
              const existingIdx = prev.findIndex((b) => b.seq === data.seq);
              if (existingIdx >= 0) {
                const existing = prev[existingIdx];
                if (!existing.commentary && data.commentary) {
                  const next = [...prev];
                  next[existingIdx] = { ...existing, commentary: data.commentary };
                  return next;
                }
                return prev;
              }
              return [...prev, data].sort((a, b) => a.seq - b.seq);
            });
            scheduleScorecardRefresh(selectedMatchId);
          } else if (data.type === "commentary" && data.ballId && data.text) {
            if (data.matchId && data.matchId !== selectedMatchId) return;
            setBalls((prev) =>
              prev.map((b) => (b.id === data.ballId ? { ...b, commentary: data.text } : b))
            );
          } else if (data.type === "chat" && data.message) {
            if (data.message.matchId && data.message.matchId !== selectedMatchId) return;
            setChatMsgs((prev) => {
              if (data.message.id && prev.some((m) => m.id === data.message.id)) return prev;
              return [...prev, data.message];
            });
          } else if (data.type === "leaderboard_update") {
            if (data.matchId && data.matchId !== selectedMatchId) return;
            loadLeaderboard(selectedMatchId);
          }
        } catch { }
      };

      ws.onclose = () => {
        if (closedByUser) return;
        setWsStatus("reconnecting");
        clearTimeout(reconnectTimer.current);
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
  }, [selectedMatchId]);

  const handleAuthSuccess = (newToken, newUser) => {
    if (authAbortRef.current) {
      authAbortRef.current.abort();
      authAbortRef.current = null;
    }
    authCheckInFlightRef.current = false;
    setToken(newToken);
    setUser(newUser);
    setAuthCheckError("");
    setAuthStatus("authenticated");
    localStorage.setItem("kb_token", newToken);
    localStorage.setItem("kb_user", JSON.stringify(newUser));
  };

  const logout = () => {
    clearSession();
  };

  const submitPrediction = async (bucket) => {
    setPredStatus("");
    setPredError(false);

    if (
      !predictionState.canPredict ||
      !Number.isInteger(predictionState.over) ||
      predictionState.over < 0 ||
      predictionState.over > 19 ||
      !Number.isInteger(predictionState.innings) ||
      predictionState.innings < 1 ||
      predictionState.innings > 2
    ) {
      setPredError(true);
      setPredStatus(predictionState.description || "Predictions are currently closed.");
      return;
    }

    if (authStatus === "checking") {
      setPredError(false);
      setPredStatus("Checking your session. Please wait a moment.");
      return;
    }
    if (authStatus === "error") {
      setPredError(true);
      setPredStatus("Session could not be verified. Use Retry above before predicting.");
      return;
    }
    if (!token || authStatus !== "authenticated") {
      setAuthModalOpen(true);
      return;
    }

    const targetInnings = predictionState.innings;
    const targetOver = predictionState.over;

    if (predInFlightRef.current) return;
    predInFlightRef.current = true;
    setPredLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/matches/${encodeURIComponent(selectedMatchId)}/predictions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          innings: targetInnings,
          over: targetOver,
          bucket,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        clearSession();
        setPredError(true);
        setPredStatus("Your session expired. Please sign in again.");
        setAuthModalOpen(true);
        return;
      }
      if (!res.ok) {
        setPredError(true);
        setPredStatus(
          data.error ||
            (res.status === 409
              ? "Prediction could not be saved because this over is locked or already predicted."
              : "Could not submit your prediction. Please try again.")
        );
        return;
      }
      setPredError(false);
      setPredStatus(`Locked in "${bucket}" runs for Over ${targetOver + 1}.`);
    } catch {
      setPredError(true);
      setPredStatus("Network error while submitting prediction. Check your connection and try again.");
    } finally {
      predInFlightRef.current = false;
      setPredLoading(false);
    }
  };

  const sendChat = async (e) => {
    e.preventDefault();
    setChatError("");
    const text = chatInput.trim();
    if (!text || chatSendInFlightRef.current) return;
    if (authStatus === "checking") {
      setChatError("Checking your session. Please wait a moment.");
      return;
    }
    if (authStatus === "error") {
      setChatError("Session could not be verified. Use Retry above before sending chat.");
      return;
    }
    if (!token || authStatus !== "authenticated") {
      setAuthModalOpen(true);
      return;
    }

    chatSendInFlightRef.current = true;
    setChatSending(true);
    try {
      const res = await fetch(`${API_BASE}/api/matches/${encodeURIComponent(selectedMatchId)}/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        clearSession();
        setChatError("Your session expired. Please sign in again.");
        setAuthModalOpen(true);
        return;
      }
      if (res.status === 422) {
        setChatError(
          data.reason
            ? `Message not posted: ${data.reason}. Please keep chat respectful.`
            : "Message not posted because it did not pass community guidelines."
        );
        return;
      }
      if (res.status === 429) {
        const retrySecs =
          Number(data.retryAfterSeconds) || Number(res.headers.get("retry-after")) || 10;
        setChatError(
          `You're sending messages too quickly. Please wait ${retrySecs} second${retrySecs === 1 ? "" : "s"} and try again.`
        );
        return;
      }
      if (res.status === 503) {
        setChatError(
          "Chat moderation is temporarily unavailable. Your message was kept below—please try again shortly."
        );
        return;
      }
      if (!res.ok) {
        setChatError(data.error || "Could not send message. Please try again.");
        return;
      }
      setChatInput("");
    } catch {
      setChatError("Network error sending message. Your draft has been preserved.");
    } finally {
      chatSendInFlightRef.current = false;
      setChatSending(false);
    }
  };

  const runAskQuery = async (queryText) => {
    const trimmed = (queryText || "").trim();
    if (!trimmed || asking) return;
    setQuestion(trimmed);
    setAsking(true);
    setAnswer("");
    setAskError("");
    try {
      const res = await fetch(`${API_BASE}/api/matches/${encodeURIComponent(selectedMatchId)}/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 400) {
        setAskError(data.error || "Please enter a valid question (1–300 characters).");
        return;
      }
      if (res.status === 429) {
        setAskError("Too many questions right now. Please wait a moment and try again.");
        return;
      }
      if (res.status === 503 || res.status >= 500) {
        setAskError(data.error || "Match assistant is temporarily unavailable. Please try again.");
        return;
      }
      if (!res.ok) {
        setAskError(data.error || "Could not answer that question right now.");
        return;
      }
      if (!data.answer) {
        setAskError("No grounded answer was returned for that question.");
        return;
      }
      setAnswer(data.answer);
    } catch {
      setAskError("Network error reaching the match assistant. Your question was kept.");
    } finally {
      setAsking(false);
    }
  };

  const askMatch = async (e) => {
    e.preventDefault();
    await runAskQuery(question);
  };

  const openLiveMatchTab = (tab = "Summary") => {
    setNavSection("Live Matches");
    setActiveTab(tab);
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
                  type="button"
                  aria-current={navSection === item ? "page" : undefined}
                  onClick={() => setNavSection(item)}
                  className={`px-3.5 py-2 rounded-lg text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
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
            <div className="relative hidden sm:block">
              <input
                type="search"
                aria-label="Search overs, wickets, and commentary"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (e.target.value.trim()) {
                    setNavSection("Live Matches");
                    setActiveTab("Commentary");
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && searchQuery) {
                    setSearchQuery("");
                  }
                }}
                placeholder="Search overs, wickets..."
                className="w-52 lg:w-64 rounded-xl bg-slate-900 border border-slate-700/80 pl-3.5 pr-8 py-2 text-sm text-white placeholder-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus:border-emerald-500 transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded text-slate-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 flex items-center justify-center text-xs"
                >
                  ×
                </button>
              )}
            </div>
            {authStatus === "checking" ? (
              <span
                role="status"
                aria-live="polite"
                className="text-xs font-medium text-slate-400 bg-slate-900 border border-slate-800 px-3 py-2 rounded-xl"
              >
                Checking session…
              </span>
            ) : authStatus === "authenticated" && user ? (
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

        {/* Compact Mobile Navigation & Search */}
        <div className="lg:hidden border-t border-slate-800/80 bg-[#0b1222]">
          <nav
            aria-label="Mobile navigation"
            className="max-w-[1440px] mx-auto px-3 py-2 flex items-center gap-1.5 overflow-x-auto"
          >
            {navItems.map((item) => (
              <button
                key={item}
                type="button"
                aria-current={navSection === item ? "page" : undefined}
                onClick={() => setNavSection(item)}
                className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                  navSection === item
                    ? "bg-slate-800 text-emerald-400 border border-emerald-500/30"
                    : "text-slate-300 hover:text-white hover:bg-slate-800/50 border border-transparent"
                }`}
              >
                {item}
              </button>
            ))}
          </nav>
          <div className="sm:hidden px-3 pb-2.5">
            <div className="relative">
              <input
                type="search"
                aria-label="Search overs, wickets, and commentary"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (e.target.value.trim()) {
                    setNavSection("Live Matches");
                    setActiveTab("Commentary");
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && searchQuery) {
                    setSearchQuery("");
                  }
                }}
                placeholder="Search overs, wickets, commentary..."
                className="w-full rounded-lg bg-slate-900 border border-slate-700/80 pl-3 pr-8 py-1.5 text-xs text-white placeholder-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus:border-emerald-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded text-slate-400 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 flex items-center justify-center text-xs"
                >
                  ×
                </button>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Fixture Ticker Bar */}
      <div className="bg-[#0e1628] border-b border-slate-800/80">
        <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-3">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-bold tracking-wider ${wsStatus === "live"
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                  : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${wsStatus === "live" ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
                  }`}
              />
              {wsStatus === "live" ? "LIVE" : wsStatus.toUpperCase()}
            </span>
            <span className="font-bold text-white">{battingTeam} vs {bowlingTeam}</span>
            <label htmlFor="match-selector" className="sr-only">
              Select match
            </label>
            <select
              id="match-selector"
              aria-label="Select match"
              value={selectedMatchId}
              onChange={(e) => selectMatch(e.target.value)}
              className="rounded-md bg-slate-900 border border-slate-700 px-2 py-1 text-xs font-medium text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
            >
              {(matches.length
                ? matches
                : [{ id: selectedMatchId, title: "IND vs AUS", status: effectiveMatchStatus }]
              ).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.id} ({m.status})
                </option>
              ))}
            </select>
          </div>
          <span className="text-slate-400 font-mono">
            Seq #{lastSeqRef.current} · Inn {currentStats.innings}
          </span>
        </div>
      </div>

      {/* Session verification failure banner (preserves stored token for retry) */}
      {authStatus === "error" && authCheckError && (
        <div
          role="alert"
          className="bg-amber-500/10 border-b border-amber-500/30"
        >
          <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200">
            <span>{authCheckError}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={validateStoredSession}
                className="px-3 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 font-medium text-amber-100 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={logout}
                className="px-3 py-1 rounded-md border border-slate-700 hover:bg-slate-800 text-slate-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
              >
                Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Desktop-First Widescreen Layout */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 lg:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT MAIN COLUMN */}
        <div className="lg:col-span-8 xl:col-span-8 space-y-5">
          {navSection === "Home" && (
            <div className="space-y-5">
              <section className="rounded-2xl bg-gradient-to-br from-[#13203b] via-[#101a30] to-[#0c1425] border border-slate-700/70 p-6 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    Featured Broadcast
                  </span>
                  <h1 className="text-2xl font-black text-white">
                    {battingTeam} vs {bowlingTeam} · {currentStats.runs}/{currentStats.wickets} (
                    {currentStats.overs} ov)
                  </h1>
                  <p className="text-sm text-slate-400">
                    Real-time PostgreSQL ball feed, WebSocket replay, over predictions, and SQL-grounded Q&A.
                  </p>
                </div>
                <button
                  onClick={() => openLiveMatchTab("Summary")}
                  className="shrink-0 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-5 py-3 text-sm transition"
                >
                  Open Match Centre
                </button>
              </section>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <section className="rounded-2xl bg-[#111827] border border-slate-800 p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-bold text-white">Active Streams</h2>
                    <button
                      type="button"
                      disabled={matchesLoading}
                      onClick={loadMatchStatus}
                      className="text-xs text-emerald-400 hover:underline disabled:opacity-50"
                    >
                      {matchesLoading ? "Refreshing…" : "Refresh"}
                    </button>
                  </div>
                  {matchesError && (
                    <div
                      role="alert"
                      className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-center justify-between gap-2"
                    >
                      <span>{matchesError}</span>
                      <button
                        type="button"
                        onClick={loadMatchStatus}
                        className="shrink-0 font-semibold text-amber-100 underline"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  {matchesLoading && matches.length === 0 ? (
                    <p role="status" className="text-xs text-slate-400 py-2">
                      Loading match streams…
                    </p>
                  ) : matchesError && matches.length === 0 ? (
                    <p className="text-xs text-slate-400 py-2">
                      Live stream metadata is unavailable right now.
                    </p>
                  ) : (
                    (matches.length
                      ? matches
                      : [{ id: selectedMatchId, title: "IND vs AUS - Live Demo T20", status: effectiveMatchStatus }]
                    ).map((m) => (
                      <div
                        key={m.id}
                        className="rounded-xl bg-slate-900 border border-slate-800 px-4 py-3 flex items-center justify-between gap-3"
                      >
                        <div>
                          <p className="text-sm font-bold text-white">{m.title}</p>
                          <p className="text-xs text-slate-400">
                            ID: {m.id} · {m.status}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            selectMatch(m.id);
                            openLiveMatchTab("Summary");
                          }}
                          className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-400"
                        >
                          {m.id === selectedMatchId ? "Active" : "Watch"}
                        </button>
                      </div>
                    ))
                  )}
                </section>

                <section className="rounded-2xl bg-[#111827] border border-slate-800 p-5 space-y-3">
                  <h2 className="text-sm font-bold text-white">Next Up</h2>
                  {UPCOMING_FIXTURES.slice(0, 2).map((fx) => (
                    <div
                      key={fx.id}
                      className="rounded-xl bg-slate-900 border border-slate-800 px-4 py-3"
                    >
                      <p className="text-sm font-bold text-white">{fx.title}</p>
                      <p className="text-xs text-slate-400 mt-0.5">{fx.time}</p>
                    </div>
                  ))}
                  <button
                    onClick={() => setNavSection("Upcoming")}
                    className="text-xs font-semibold text-emerald-400 hover:underline"
                  >
                    See all upcoming fixtures →
                  </button>
                </section>
              </div>
            </div>
          )}

          {navSection === "Upcoming" && (
            <section className="rounded-2xl bg-[#111827] border border-slate-800 p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-xl font-black text-white">Upcoming Fixtures</h1>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Scheduled series cards (demo fixtures until external schedule feed is attached)
                  </p>
                </div>
                <button
                  onClick={() => openLiveMatchTab("Predictions")}
                  className="text-xs font-semibold px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-400"
                >
                  Live Predictions
                </button>
              </div>
              <div className="space-y-3">
                {UPCOMING_FIXTURES.map((fx) => (
                  <div
                    key={fx.id}
                    className="rounded-xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-800 text-emerald-300">
                        {fx.tag}
                      </span>
                      <h2 className="text-base font-bold text-white mt-1.5">{fx.title}</h2>
                      <p className="text-xs text-slate-400">{fx.venue}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs font-semibold text-slate-200">{fx.time}</p>
                      <button
                        onClick={() => openLiveMatchTab("Summary")}
                        className="mt-2 text-xs font-semibold text-emerald-400 hover:underline"
                      >
                        Preview live stream →
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {navSection === "Results" && (
            <section className="rounded-2xl bg-[#111827] border border-slate-800 p-6 space-y-4">
              <h1 className="text-xl font-black text-white">Recent Results</h1>
              <div className="space-y-3">
                {COMPLETED_RESULTS.map((resItem) => (
                  <div
                    key={resItem.id}
                    className="rounded-xl bg-slate-900 border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div>
                      <h2 className="text-base font-bold text-white">{resItem.title}</h2>
                      <p className="text-sm text-slate-300 mt-1">{resItem.summary}</p>
                    </div>
                    <span className="text-xs font-bold px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      {resItem.margin}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {navSection === "Rankings" && (
            <section className="rounded-2xl bg-[#111827] border border-slate-800 p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-xl font-black text-white">Predictor Rankings</h1>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Live standings from scored over predictions for {selectedMatchId}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={leaderboardLoading}
                  onClick={loadLeaderboard}
                  className="text-xs font-semibold px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-emerald-400 disabled:opacity-50"
                >
                  {leaderboardLoading ? "Loading…" : "Refresh"}
                </button>
              </div>
              {leaderboardError ? (
                <div
                  role="alert"
                  className="rounded-xl bg-red-500/10 border border-red-500/30 p-4 text-sm text-red-200 flex items-center justify-between gap-3"
                >
                  <span>{leaderboardError}</span>
                  <button
                    type="button"
                    onClick={loadLeaderboard}
                    className="shrink-0 rounded-lg bg-red-500/20 hover:bg-red-500/30 px-3 py-1.5 text-xs font-semibold text-red-100"
                  >
                    Retry
                  </button>
                </div>
              ) : leaderboardLoading && leaderboard.length === 0 ? (
                <div role="status" className="rounded-xl bg-slate-900 border border-slate-800 p-6 text-sm text-slate-400">
                  Loading standings…
                </div>
              ) : leaderboard.length === 0 ? (
                <div className="rounded-xl bg-slate-900 border border-slate-800 p-6 text-sm text-slate-400">
                  No scored predictions yet. Submit a bucket in{" "}
                  <button
                    onClick={() => openLiveMatchTab("Predictions")}
                    className="text-emerald-400 underline"
                  >
                    Live Matches → Predictions
                  </button>
                  .
                </div>
              ) : (
                <div className="divide-y divide-slate-800 rounded-xl bg-slate-900 border border-slate-800 overflow-hidden">
                  {leaderboard.map((row) => (
                    <div
                      key={row.userId}
                      className="px-4 py-3 flex items-center justify-between text-sm"
                    >
                      <span className="font-semibold text-white">
                        #{row.rank} · {row.name}
                      </span>
                      <span className="font-bold text-emerald-400">{row.points} pts</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {navSection === "Live Matches" && (
            <>
              {/* HERO LIVE SCOREBOARD */}
              <section
                aria-live="polite"
                className="rounded-2xl bg-gradient-to-br from-[#13203b] via-[#101a30] to-[#0c1425] border border-slate-700/70 p-6 shadow-2xl"
              >
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-bold">
                        {battingTeam}
                      </span>
                      <span className="text-xs font-semibold text-slate-200">
                        {battingTeamFull}
                      </span>
                      <span className="text-slate-600">•</span>
                      <span className="text-xs text-slate-400">
                        Innings {currentStats.innings} vs{" "}
                        <strong className="text-slate-200">{bowlingTeamFull}</strong>
                      </span>
                      {isContinuousDemo && demoCycle && demoCycle > 1 ? (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                          Cycle #{demoCycle}
                        </span>
                      ) : null}
                      {scorecard?.match?.format ? (
                        <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-slate-800/80 text-slate-300 border border-slate-700/80">
                          {scorecard.match.format}
                        </span>
                      ) : null}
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
                      {scorecard?.match?.venue ? `${scorecard.match.venue} · ` : ""}
                      {scorecard?.match?.tossWinner && scorecard?.match?.tossDecision
                        ? `Toss: ${scorecard.match.tossWinner.shortName} chose to ${scorecard.match.tossDecision.toLowerCase()} · `
                        : ""}
                      {currentStats.legalBalls} legal deliveries
                    </p>

                    {displayResult && (
                      <div
                        role="status"
                        className="inline-flex items-center gap-2 rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-3 py-1.5 text-xs font-semibold text-emerald-300"
                      >
                        {displayResult}
                      </div>
                    )}

                    {!displayResult && displayTarget && currentStats.innings === 2 && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-slate-900/70 border border-slate-800 px-3 py-2 text-xs text-slate-300">
                        <span>
                          Target: <strong className="text-white tabular-nums">{displayTarget.target}</strong>
                        </span>
                        <span>
                          Need <strong className="text-emerald-400 tabular-nums">{displayTarget.runsNeeded}</strong> off{" "}
                          <strong className="text-white tabular-nums">{displayTarget.ballsRemaining}</strong> balls
                        </span>
                        <span>
                          RRR: <strong className="text-amber-300 tabular-nums">{displayTarget.requiredRunRate}</strong>
                        </span>
                      </div>
                    )}

                    {hasTeamMetadata && (
                      <p className="text-[11px] text-slate-500">
                        Fictional demo teams &amp; squads for live simulation
                      </p>
                    )}

                    {isLegacyMatch && (
                      <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-1.5 inline-block">
                        Legacy historical match data (pre-M8). Preserved as-is without rewriting persisted balls.
                      </p>
                    )}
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
                  {viewBalls.length === 0 ? (
                    <span className="text-xs text-slate-500">Connecting to live ball stream...</span>
                  ) : (
                    viewBalls.slice(-12).map((b) => {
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
              <div
                role="tablist"
                aria-label="Match centre sections"
                className="border-b border-slate-800 flex items-center gap-1 overflow-x-auto"
              >
                {mainTabs.map((t) => (
                  <button
                    key={t}
                    role="tab"
                    aria-selected={activeTab === t}
                    onClick={() => setActiveTab(t)}
                    className={`px-4 py-3 text-sm font-semibold border-b-2 transition whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${activeTab === t
                        ? "border-emerald-400 text-emerald-400"
                        : "border-transparent text-slate-400 hover:text-white"
                      }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              {/* INNINGS SWITCHER */}
              {inningsList.length > 1 && (
                <div
                  role="group"
                  aria-label="Select innings"
                  className="flex flex-wrap items-center gap-2"
                >
                  <span className="text-xs font-medium text-slate-400">Viewing:</span>
                  {inningsList.map((inn) => {
                    const innTeam =
                      scorecard?.innings?.find((i) => i.innings === inn)?.battingTeam?.shortName ||
                      (inn % 2 === 1 ? "IND" : "AUS");
                    const selected = activeViewInnings === inn;
                    return (
                      <button
                        key={inn}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setSelectedInnings(inn)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 ${
                          selected
                            ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                            : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white"
                        }`}
                      >
                        Innings {inn} · {innTeam}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* SUMMARY TAB */}
              {activeTab === "Summary" && (
                <div className="space-y-4">
                  <CreaseCard scorecard={scorecard} loading={scorecardLoading} />

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5">
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3">
                        Innings {activeViewInnings} Snapshot
                      </h3>
                      <div className="grid grid-cols-3 gap-3 text-center">
                        <div className="rounded-xl bg-slate-900 border border-slate-800 p-3">
                          <p className="text-xl font-extrabold text-white">{viewStats.dots}</p>
                          <p className="text-[11px] text-slate-400 mt-0.5">Dots</p>
                        </div>
                        <div className="rounded-xl bg-slate-900 border border-slate-800 p-3">
                          <p className="text-xl font-extrabold text-emerald-400">{viewStats.fours}</p>
                          <p className="text-[11px] text-slate-400 mt-0.5">Fours</p>
                        </div>
                        <div className="rounded-xl bg-slate-900 border border-slate-800 p-3">
                          <p className="text-xl font-extrabold text-violet-400">{viewStats.sixes}</p>
                          <p className="text-[11px] text-slate-400 mt-0.5">Sixes</p>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5 flex flex-col justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                          {scorecard?.match?.hasPlayerData ? "Current Partnership" : "Current Partnership (Anonymous)"}
                        </h3>
                        <p className="text-2xl font-extrabold text-white tabular-nums">
                          {activeScorecardInnings?.partnerships?.at(-1)?.runs ?? partnership.runs}{" "}
                          <span className="text-sm font-medium text-slate-400">runs</span>{" "}
                          <span className="text-sm font-normal text-slate-400">
                            ({activeScorecardInnings?.partnerships?.at(-1)?.legalBalls ?? partnership.legalBalls} legal balls)
                          </span>
                        </p>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        {scorecard?.match?.hasPlayerData &&
                        activeScorecardInnings?.partnerships?.at(-1)?.batter1
                          ? `${activeScorecardInnings.partnerships.at(-1).batter1}${
                              activeScorecardInnings.partnerships.at(-1).batter2
                                ? ` & ${activeScorecardInnings.partnerships.at(-1).batter2}`
                                : ""
                            } · Innings ${activeViewInnings}`
                          : `Calculated since the last wicket in Innings ${activeViewInnings}. Player names are omitted because this match does not store batter or bowler IDs.`}
                      </p>
                    </div>
                  </div>

                  {/* Latest Overs */}
                  <div className="rounded-2xl bg-[#111827] border border-slate-800 p-5">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-bold text-white">
                        Recent Overs · Innings {activeViewInnings}
                      </h3>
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
                              <span className="text-xs font-bold text-slate-200 w-24">
                                Inn {ov.innings} · Ov {ov.over + 1}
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
                <ScorecardPanel
                  scorecard={scorecard}
                  loading={scorecardLoading}
                  error={scorecardError}
                  onRetry={() => loadScorecard(selectedMatchId)}
                  activeViewInnings={activeViewInnings}
                  onSelectInnings={setSelectedInnings}
                  fallbackInningsList={inningsList}
                  fallbackStatsFn={(inn) => computeInningsStats(viewBalls, inn)}
                  fallbackFow={fow}
                />
              )}

              {/* COMMENTARY TAB */}
              {activeTab === "Commentary" && (
                <div className="space-y-4">
                  {searchQuery.trim() && (
                    <div
                      role="status"
                      aria-live="polite"
                      className="rounded-xl bg-slate-900 border border-slate-800 px-4 py-2.5 flex items-center justify-between gap-2 text-xs text-slate-300"
                    >
                      <span>
                        Showing{" "}
                        <strong className="text-white">
                          {filteredOverGroups.reduce((sum, ov) => sum + ov.balls.length, 0)}
                        </strong>{" "}
                        matching deliver{filteredOverGroups.reduce((sum, ov) => sum + ov.balls.length, 0) === 1 ? "y" : "ies"} for{" "}
                        <span className="text-emerald-400">"{searchQuery.trim()}"</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setSearchQuery("")}
                        className="shrink-0 font-semibold text-emerald-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 rounded-sm"
                      >
                        Clear search
                      </button>
                    </div>
                  )}
                  {filteredOverGroups.length === 0 ? (
                    <div className="rounded-2xl bg-[#111827] border border-slate-800 p-8 text-center text-sm text-slate-400 space-y-3">
                      <p>
                        {searchQuery.trim()
                          ? `No deliveries match "${searchQuery.trim()}".`
                          : "No deliveries recorded yet."}
                      </p>
                      {searchQuery.trim() && (
                        <button
                          type="button"
                          onClick={() => setSearchQuery("")}
                          className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                        >
                          Clear search
                        </button>
                      )}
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
                                className={`px-5 py-3 flex items-center justify-between gap-3 ${b.wickets > 0 ? "bg-red-500/5" : b.runs >= 4 ? "bg-emerald-500/5" : ""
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
                                      {b.commentary
                                        ? b.commentary
                                        : b.wickets > 0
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
                                    <p className="text-[11px] text-slate-500">
                                      Seq #{b.seq}
                                      {b.extraType ? ` · ${b.extraType.replace("_", " ")}` : ""}
                                      {b.wicketType ? ` · ${b.wicketType.replace("_", " ")}` : ""}
                                      {b.commentary ? " · AI commentary" : ""}
                                    </p>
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
                      { label: "Total Deliveries", value: viewBalls.length },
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
                      <h3 className="text-lg font-bold text-white">{predictionState.heading}</h3>
                      <p className="text-xs text-slate-400 mt-0.5">{predictionState.description}</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-full border ${predictionState.status === "open"
                          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                          : predictionState.status === "locked"
                            ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                            : "bg-slate-800 text-slate-300 border-slate-700"
                        }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${predictionState.status === "open"
                            ? "bg-emerald-400"
                            : predictionState.status === "locked"
                              ? "bg-amber-400"
                              : "bg-slate-400"
                          }`}
                      />
                      {predictionState.badge}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {[
                      { bucket: "0-5", desc: "Tight bowling over" },
                      { bucket: "6-10", desc: "Steady rotation" },
                      { bucket: "11+", desc: "Big hitting over" },
                    ].map((item) => {
                      const disabled = predLoading || !predictionState.canPredict;
                      return (
                        <button
                          key={item.bucket}
                          type="button"
                          disabled={disabled}
                          onClick={() => submitPrediction(item.bucket)}
                          className="rounded-2xl bg-slate-900 border border-slate-700 enabled:hover:border-emerald-500 enabled:hover:bg-emerald-500/10 p-5 text-center transition disabled:opacity-50 disabled:cursor-not-allowed group focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                        >
                          <p className="text-2xl font-black text-white group-enabled:group-hover:text-emerald-400">
                            {item.bucket}
                          </p>
                          <p className="text-xs text-slate-400 mt-1">{item.desc}</p>
                        </button>
                      );
                    })}
                  </div>

                  {predStatus && (
                    <div
                      role="status"
                      aria-live="polite"
                      className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${predError
                          ? "bg-red-500/10 border-red-500/30 text-red-300"
                          : "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                        }`}
                    >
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
                    <div className="flex items-center gap-3">
                      <span className="text-[11px] text-slate-400">Moderated · 5 msgs / 10s</span>
                      {chatLoadError && (
                        <button
                          type="button"
                          onClick={loadChat}
                          className="text-[11px] font-semibold text-emerald-400 hover:underline"
                        >
                          Retry
                        </button>
                      )}
                    </div>
                  </div>
                  {chatLoadError && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-200 flex items-center justify-between gap-2"
                    >
                      <span>{chatLoadError}</span>
                      <button
                        type="button"
                        onClick={loadChat}
                        className="shrink-0 font-semibold text-red-100 underline"
                      >
                        Retry
                      </button>
                    </div>
                  )}
                  <div className="h-80 overflow-y-auto space-y-2.5 pr-1">
                    {chatLoading && chatMsgs.length === 0 ? (
                      <div role="status" className="h-full flex items-center justify-center text-sm text-slate-400">
                        Loading chat history…
                      </div>
                    ) : chatLoadError && chatMsgs.length === 0 ? (
                      <div className="h-full flex items-center justify-center text-sm text-slate-500">
                        Chat history could not be loaded.
                      </div>
                    ) : chatMsgs.length === 0 ? (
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
                      aria-label="Chat message"
                      disabled={chatSending}
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      placeholder={user ? "Share your take..." : "Sign in to chat..."}
                      className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-4 py-2.5 text-sm text-white focus:outline-none focus:border-emerald-500 disabled:opacity-60"
                    />
                    <button
                      type="submit"
                      disabled={chatSending}
                      className="rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-5 text-sm transition disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {chatSending ? "Sending…" : "Send"}
                    </button>
                  </form>
                  {chatError && (
                    <p
                      role="alert"
                      aria-live="assertive"
                      className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300"
                    >
                      {chatError}
                    </p>
                  )}
                </div>
              )}
            </>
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
            <div className="flex flex-wrap gap-1.5">
              {AI_QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={asking}
                  onClick={() => runAskQuery(prompt)}
                  className="text-[11px] font-medium px-2.5 py-1 rounded-lg bg-slate-900/90 hover:bg-slate-800 text-slate-300 hover:text-emerald-300 border border-slate-700/80 transition disabled:opacity-60"
                >
                  {prompt}
                </button>
              ))}
            </div>
            <form onSubmit={askMatch} className="flex gap-2">
              <input
                type="text"
                aria-label="Ask the match a question"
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
            {askError && (
              <div
                role="alert"
                aria-live="assertive"
                className="rounded-xl bg-red-500/10 border border-red-500/30 p-3 text-xs leading-relaxed text-red-300"
              >
                {askError}
              </div>
            )}
            {answer && (
              <div
                role="status"
                aria-live="polite"
                className="rounded-xl bg-slate-900/90 border border-slate-700 p-3.5 text-xs leading-relaxed text-slate-200"
              >
                {answer}
              </div>
            )}
          </section>

          {/* Match Info */}
          <section className="rounded-2xl bg-[#111827] border border-slate-800 p-5 text-xs space-y-2.5">
            <h3 className="text-sm font-bold text-white mb-2">Match Information</h3>
            {[
              [
                "Fixture",
                hasTeamMetadata
                  ? `${scorecard.match.teamA.shortName} vs ${scorecard.match.teamB.shortName}`
                  : "IND vs AUS",
              ],
              ["Format", scorecard?.match?.format || "T20 Demo Match"],
              scorecard?.match?.venue ? ["Venue", scorecard.match.venue] : null,
              scorecard?.match?.tossWinner && scorecard?.match?.tossDecision
                ? [
                    "Toss",
                    `${scorecard.match.tossWinner.shortName} (${scorecard.match.tossDecision.toLowerCase()})`,
                  ]
                : null,
              displayResult ? ["Result", displayResult] : null,
              ["Match Status", effectiveMatchStatus],
              ["Sync Status", wsStatus.toUpperCase()],
              ["Current Innings", `#${currentStats.innings}${isContinuousDemo && demoCycle && demoCycle > 1 ? ` (Cycle #${demoCycle})` : ""}`],
              ["Match ID", selectedMatchId],
            ]
              .filter(Boolean)
              .map(([label, val], idx, arr) => (
              <div
                key={label}
                className={`flex justify-between py-1.5 ${idx < arr.length - 1 ? "border-b border-slate-800/80" : ""
                  }`}
              >
                <span className="text-slate-400">{label}</span>
                <span
                  className={`font-semibold ${label === "Sync Status" ? "text-emerald-400" : "text-white"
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
                type="button"
                disabled={leaderboardLoading}
                onClick={loadLeaderboard}
                className="text-xs font-medium text-emerald-400 hover:underline disabled:opacity-50"
              >
                {leaderboardLoading ? "Loading…" : "Refresh"}
              </button>
            </div>
            {leaderboardError ? (
              <div
                role="alert"
                className="rounded-xl bg-red-500/10 border border-red-500/30 px-3 py-2.5 text-xs text-red-200 flex items-center justify-between gap-2"
              >
                <span>{leaderboardError}</span>
                <button
                  type="button"
                  onClick={loadLeaderboard}
                  className="shrink-0 font-semibold text-red-100 underline"
                >
                  Retry
                </button>
              </div>
            ) : leaderboardLoading && leaderboard.length === 0 ? (
              <p role="status" className="text-xs text-slate-400">
                Loading leaderboard…
              </p>
            ) : leaderboard.length === 0 ? (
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
                        className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${row.rank === 1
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
