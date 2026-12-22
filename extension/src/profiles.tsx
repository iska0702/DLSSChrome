import React, { useState } from "react";
export type Profile = {
  id: string;
  name: string;
  domain: string;
  sharpness: number;
};
export const defaults: Profile[] = [
  { id: "max-quality", name: "Maximum Quality", domain: "", sharpness: 0.2 },
  { id: "balanced", name: "Balanced", domain: "", sharpness: 0.3 },
  {
    id: "max-performance",
    name: "Maximum Performance",
    domain: "",
    sharpness: 0,
  },
  { id: "low-latency", name: "Low Latency", domain: "", sharpness: 0.1 },
  { id: "youtube", name: "YouTube", domain: "youtube.com", sharpness: 0.22 },
  {
    id: "video-streaming",
    name: "Video Streaming",
    domain: "",
    sharpness: 0.25,
  },
  { id: "webgl-gaming", name: "WebGL Gaming", domain: "", sharpness: 0.35 },
  { id: "cloud-gaming", name: "Cloud Gaming", domain: "", sharpness: 0.4 },
  { id: "custom", name: "Custom", domain: "", sharpness: 0.3 },
];
export function ProfileEditor({
  profiles,
  selected,
  save,
}: {
  profiles: Profile[];
  selected: string;
  save: (profiles: Profile[], selected: string) => void;
}) {
  const p = profiles.find((p) => p.id === selected) || profiles[0];
  const [notice, setNotice] = useState("");
  function update(patch: Partial<Profile>) {
    save(
      profiles.map((profile) =>
        profile.id === p.id ? { ...profile, ...patch } : profile,
      ),
      p.id,
    );
  }
  function add() {
    const id = crypto.randomUUID();
    save(
      [...profiles, { id, name: "Custom profile", domain: "", sharpness: 0.3 }],
      id,
    );
  }
  function remove() {
    if (profiles.length <= 1) return;
    const next = profiles.filter((profile) => profile.id !== p.id);
    save(next, next[0].id);
  }
  function exportFile() {
    const blob = new Blob([JSON.stringify({ profiles, selected }, null, 2)], {
        type: "application/json",
      }),
      url = URL.createObjectURL(blob),
      a = document.createElement("a");
    a.href = url;
    a.download = "neuralchrome-profiles.json";
    a.click();
    URL.revokeObjectURL(url);
  }
  async function importFile(file?: File) {
    if (!file) return;
    try {
      const input = JSON.parse(await file.text());
      if (
        !Array.isArray(input.profiles) ||
        input.profiles.length === 0 ||
        input.profiles.length > 100
      )
        throw Error("Invalid profile list");
      const valid = input.profiles.every(
        (p: Profile) =>
          typeof p.id === "string" &&
          p.id.length < 200 &&
          typeof p.name === "string" &&
          p.name.trim() &&
          p.name.length < 100 &&
          typeof p.domain === "string" &&
          p.domain.length < 255 &&
          Number.isFinite(p.sharpness) &&
          p.sharpness >= 0 &&
          p.sharpness <= 1,
      );
      if (
        !valid ||
        new Set(input.profiles.map((p: Profile) => p.id)).size !==
          input.profiles.length
      )
        throw Error("Invalid profile data");
      const id = input.profiles.some((p: Profile) => p.id === input.selected)
        ? input.selected
        : input.profiles[0].id;
      save(input.profiles, id);
      setNotice("Imported");
    } catch (e) {
      setNotice(String(e));
    }
  }
  return (
    <section className="panel">
      <h2>Application profiles</h2>
      <label>Active profile</label>
      <select value={p.id} onChange={(e) => save(profiles, e.target.value)}>
        {profiles.map((profile) => (
          <option value={profile.id} key={profile.id}>
            {profile.name}
          </option>
        ))}
      </select>
      <label>
        Profile name
        <input
          value={p.name}
          maxLength={99}
          onChange={(e) => update({ name: e.target.value })}
        />
      </label>
      <label>
        Domain override
        <input
          value={p.domain}
          placeholder="example.com"
          onChange={(e) =>
            update({ domain: e.target.value.toLowerCase().trim() })
          }
        />
      </label>
      <label>
        NIS sharpness · {Math.round(p.sharpness * 100)}%{" "}
        <input
          type="range"
          min="0"
          max="1"
          step=".01"
          value={p.sharpness}
          onChange={(e) => update({ sharpness: Number(e.target.value) })}
        />
      </label>
      <p>
        Applied when starting the NIS renderer. These profiles control
        sharpening, while scale remains 2×.
      </p>
      <div className="actions">
        <button onClick={add}>New profile</button>
        <button onClick={remove} disabled={profiles.length === 1}>
          Delete
        </button>
        <button onClick={exportFile}>Export JSON</button>
        <button
          onClick={() => document.getElementById("profileImport")?.click()}
        >
          Import JSON
        </button>
        <button onClick={() => save(defaults, "balanced")}>
          Restore defaults
        </button>
      </div>
      <input
        hidden
        id="profileImport"
        type="file"
        accept="application/json"
        onChange={(e) => importFile(e.target.files?.[0])}
      />
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
