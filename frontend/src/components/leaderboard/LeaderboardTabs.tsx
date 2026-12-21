"use client";

import React, { useRef } from "react";
import { FiAward, FiTrendingUp, FiUsers } from "react-icons/fi";

type Tab = "top_predictors" | "most_active" | "top_referrers";

interface LeaderboardTabsProps {
  activeTab: Tab;
  onTabChange: (tab: Tab) => void;
}

const tabs: { key: Tab; label: string; icon: React.ElementType }[] = [
  { key: "top_predictors", label: "Top Predictors", icon: FiAward },
  { key: "most_active", label: "Most Active", icon: FiTrendingUp },
  { key: "top_referrers", label: "Top Referrers", icon: FiUsers },
];

export default function LeaderboardTabs({
  activeTab,
  onTabChange,
}: LeaderboardTabsProps) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;

    switch (e.key) {
      case "ArrowRight":
        nextIndex = (index + 1) % tabs.length;
        break;
      case "ArrowLeft":
        nextIndex = (index - 1 + tabs.length) % tabs.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = tabs.length - 1;
        break;
      default:
        return;
    }

    e.preventDefault();
    const nextTab = tabs[nextIndex];
    onTabChange(nextTab.key);
    tabRefs.current[nextIndex]?.focus();
  };

  return (
    <div role="tablist" aria-label="Leaderboard categories" className="flex gap-2 p-1 rounded-xl bg-surface-card">
      {tabs.map((tab, index) => {
        const Icon = tab.icon;
        const isActive = activeTab === tab.key;

        return (
          <button
            key={tab.key}
            ref={(el) => {
              tabRefs.current[index] = el;
            }}
            role="tab"
            id={`leaderboard-tab-${tab.key}`}
            aria-selected={isActive}
            aria-controls={`leaderboard-panel-${tab.key}`}
            tabIndex={isActive ? 0 : -1}
            onClick={() => onTabChange(tab.key)}
            onKeyDown={(e) => handleKeyDown(e, index)}
            className={`flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] min-w-[44px] rounded-lg text-sm font-medium transition-all ${
              isActive
                ? "bg-primary-600 text-white shadow-lg shadow-primary-600/25"
                : "text-slate-400 hover:text-white hover:bg-surface-hover"
            }`}
          >
            <Icon className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}
