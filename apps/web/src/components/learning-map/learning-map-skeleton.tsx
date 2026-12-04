"use client";

/**
 * Presentational loading skeleton for the Learning Map.
 *
 * Mirrors the real <LearningMapView> chrome — topbar with stat chips, a
 * horizontal row of topic cards, the side panel, and the detail panel — so the
 * page shows structure immediately instead of a blank stage while
 * `GET /learning-map` is in flight. Purely visual: no data, no network, no
 * props. When the map resolves it is swapped for the real view.
 */
export function LearningMapSkeleton() {
  // Same shapes as the tile layout: a row of stat tiles, a row of topic
  // cards, and the detail tile. Soft fills pulse while the map loads.
  const bar = "rounded-full bg-fill";
  return (
    <div
      aria-hidden="true"
      className="flex min-h-0 flex-1 flex-col gap-3 motion-safe:animate-pulse md:gap-6"
    >
      {/* Stat tiles */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:gap-6 lg:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className={`rounded-tile bg-white p-5 shadow-hair ${i === 4 ? "hidden lg:block" : ""}`}
          >
            <div className={`h-3 w-16 ${bar}`} />
            <div className="mt-4 h-8 w-12 rounded-lg bg-fill" />
          </div>
        ))}
      </div>

      {/* Topic cards */}
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="flex h-[196px] w-[224px] flex-shrink-0 flex-col rounded-tile bg-white p-5 shadow-hair"
          >
            <div className="flex items-center justify-between">
              <div className={`h-3 w-14 ${bar}`} />
              <div className={`h-3 w-10 ${bar}`} />
            </div>
            <div className="mt-auto space-y-2">
              <div className={`h-4 w-3/4 ${bar}`} />
              <div className={`h-3 w-1/2 ${bar}`} />
            </div>
            <div className="mt-4 h-[54px] w-[54px] rounded-full bg-fill" />
          </div>
        ))}
      </div>

      {/* Detail tile */}
      <div className="rounded-tile bg-white p-6 shadow-hair">
        <div className={`h-5 w-48 ${bar}`} />
        <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rounded-tile-sm bg-fill/60 p-4">
              <div className="h-3 w-14 rounded-full bg-fill" />
              <div className="mt-3 h-5 w-10 rounded-lg bg-fill" />
            </div>
          ))}
        </div>
        <div className="mt-5 space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="flex h-11 items-center gap-3 border-b border-hair last:border-b-0">
              <span className="h-2 w-2 rounded-full bg-fill" />
              <div className={`h-3 flex-1 ${bar}`} />
              <div className={`h-3 w-10 ${bar}`} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
