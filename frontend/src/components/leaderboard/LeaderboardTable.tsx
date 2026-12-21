import React, { useMemo, useState } from "react";
import type { PlayerStats } from "@/types";
import PlayerRow from "./PlayerRow";
import { FiUser } from "react-icons/fi";

interface LeaderboardTableProps {
  players: PlayerStats[];
  currentUser?: string;
}

type SortKey = "rank" | "address" | "points" | "bets" | "won" | "winRate";
type SortDirection = "ascending" | "descending";

const getSortValue = (player: PlayerStats, key: SortKey): number | string => {
  switch (key) {
    case "address":
      return player.address.toLowerCase();
    case "points":
      return player.points;
    case "bets":
      return player.totalBets ?? 0;
    case "won":
      return player.wonBets ?? 0;
    case "winRate":
      return player.winRate ?? 0;
    case "rank":
    default:
      return 0;
  }
};

export default function LeaderboardTable({
  players,
  currentUser,
}: LeaderboardTableProps) {
  const [sortKey, setSortKey] = useState<SortKey>("rank");
  const [sortDirection, setSortDirection] = useState<SortDirection>("ascending");

  const sortedPlayers = useMemo(() => {
    if (sortKey === "rank") {
      return sortDirection === "ascending" ? players : [...players].reverse();
    }
    const sorted = [...players].sort((a, b) => {
      const aVal = getSortValue(a, sortKey);
      const bVal = getSortValue(b, sortKey);
      if (typeof aVal === "string" && typeof bVal === "string") {
        return aVal.localeCompare(bVal);
      }
      return (aVal as number) - (bVal as number);
    });
    return sortDirection === "ascending" ? sorted : sorted.reverse();
  }, [players, sortKey, sortDirection]);

  const currentUserPlayer = currentUser
    ? players.find((p) => p.address === currentUser)
    : undefined;
  const currentUserRank = currentUserPlayer
    ? players.indexOf(currentUserPlayer) + 1
    : undefined;

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDirection((prev) =>
        prev === "ascending" ? "descending" : "ascending"
      );
    } else {
      setSortKey(key);
      setSortDirection("ascending");
    }
  };

  const ariaSortFor = (key: SortKey): "ascending" | "descending" | "none" =>
    sortKey === key ? sortDirection : "none";

  const renderSortHeader = (
    key: SortKey,
    label: string,
    className: string
  ) => (
    <th
      scope="col"
      aria-sort={ariaSortFor(key)}
      className={className}
    >
      <button
        type="button"
        onClick={() => handleSort(key)}
        className="inline-flex items-center gap-1 min-h-[44px] min-w-[44px] text-left hover:text-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
      >
        {label}
        <span aria-hidden="true" className="text-xs">
          {sortKey === key
            ? sortDirection === "ascending"
              ? "\u25B2"
              : "\u25BC"
            : "\u21C5"}
        </span>
      </button>
    </th>
  );

  return (
    <div>
      {/* Pinned "Your Rank" card */}
      {currentUserPlayer && currentUserRank && (
        <div className="mb-4 p-4 rounded-xl border border-primary-500/30 bg-primary-500/5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-primary-500/20 flex items-center justify-center">
                <FiUser className="w-4 h-4 text-primary-400" />
              </div>
              <div>
                <span className="text-sm text-slate-400">Your Rank</span>
                <p className="font-heading font-bold text-lg text-white">#{currentUserRank}</p>
              </div>
            </div>
            <div className="text-right">
              <span className="text-sm text-slate-400">Points</span>
              <p className="font-heading font-bold text-lg text-primary-400">
                {currentUserPlayer.points.toLocaleString()}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">
            Leaderboard of players ranked by points, bets, and win rate
          </caption>
          <thead>
            <tr className="text-left text-slate-500 border-b border-surface-border">
              {renderSortHeader("rank", "#", "pb-3 pr-4 w-14")}
              {renderSortHeader("address", "Player", "pb-3 pr-4")}
              {renderSortHeader("points", "Points", "pb-3 pr-4 text-right")}
              {renderSortHeader(
                "bets",
                "Bets",
                "pb-3 pr-4 text-right hidden sm:table-cell"
              )}
              {renderSortHeader(
                "won",
                "Won",
                "pb-3 pr-4 text-right hidden sm:table-cell"
              )}
              {renderSortHeader("winRate", "Win Rate", "pb-3 text-right")}
            </tr>
          </thead>
          <tbody>
            {sortedPlayers.map((player, index) => (
              <PlayerRow
                key={player.address}
                player={player}
                rank={index + 1}
                isCurrentUser={player.address === currentUser}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
