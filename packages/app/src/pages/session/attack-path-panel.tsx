import { useParams } from "@solidjs/router"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import type { Blackboard, BlackboardRelation } from "@hivehack-io/sdk/v2/client"
import { useSync } from "../../context/sync"
import { useSDK } from "../../context/sdk"
import { useLanguage } from "@/context/language"
import { DateTime } from "luxon"
import { showToast } from "@hivehack-io/ui/toast"

const NODE_WIDTH = 248
const MIN_NODE_HEIGHT = 78
const MAX_NODE_HEIGHT = 132
const NODE_FOOTER_HEIGHT = 24
const LAYER_GAP = 108
const NODE_GAP = 26
const PADDING = 64
const MIN_SCALE = 0.25
const MAX_SCALE = 3

const BLACKBOARD_KIND_LABEL: Record<string, string> = {
  target_asset: "目标资产",
  infra: "基础设施",
  auth: "认证信息",
  constraint: "业务约束",
  verified_path: "已验证路径",
  finding: "关键发现",
  vulnerability: "漏洞",
  exploit: "利用",
  poc: "POC",
  attack_chain: "攻击链",
  generic: "通用",
}

const RELATION_KIND_LABEL: Record<string, string> = {
  discovered_on: "发现于",
  leads_to: "导致",
  exploits: "利用",
  depends_on: "依赖",
  confirmed_by: "被验证",
  pending: "待确认",
}

const LAYER_RANK: Record<string, number> = {
  target_asset: 0,
  target: 0,
  infra: 1,
  constraint: 1,
  auth: 2,
  finding: 3,
  vulnerability: 4,
  poc: 5,
  exploit: 6,
  attack_chain: 7,
  verified_path: 7,
  generic: 8,
}

const NODE_STYLE: Record<string, { fill: string; stroke: string; label: string; glow: string }> = {
  target_asset: { fill: "rgba(8,20,34,0.72)", stroke: "#38bdf8", label: "#7dd3fc", glow: "rgba(56,189,248,0.42)" },
  target: { fill: "rgba(8,20,34,0.72)", stroke: "#38bdf8", label: "#7dd3fc", glow: "rgba(56,189,248,0.42)" },
  infra: { fill: "rgba(8,20,34,0.72)", stroke: "#fbbf24", label: "#fcd34d", glow: "rgba(251,191,36,0.34)" },
  auth: { fill: "rgba(8,20,34,0.72)", stroke: "#a78bfa", label: "#c4b5fd", glow: "rgba(167,139,250,0.38)" },
  finding: { fill: "rgba(8,20,34,0.72)", stroke: "#34d399", label: "#6ee7b7", glow: "rgba(52,211,153,0.34)" },
  vulnerability: { fill: "rgba(8,20,34,0.72)", stroke: "#fb7185", label: "#fda4af", glow: "rgba(251,113,133,0.4)" },
  exploit: { fill: "rgba(8,20,34,0.72)", stroke: "#fb923c", label: "#fdba74", glow: "rgba(251,146,60,0.38)" },
  poc: { fill: "rgba(8,20,34,0.72)", stroke: "#f472b6", label: "#f9a8d4", glow: "rgba(244,114,182,0.34)" },
  attack_chain: { fill: "rgba(8,20,34,0.72)", stroke: "#818cf8", label: "#a5b4fc", glow: "rgba(129,140,248,0.38)" },
  verified_path: { fill: "rgba(8,20,34,0.72)", stroke: "#818cf8", label: "#a5b4fc", glow: "rgba(129,140,248,0.38)" },
  constraint: { fill: "rgba(8,20,34,0.72)", stroke: "#fbbf24", label: "#fcd34d", glow: "rgba(251,191,36,0.34)" },
  generic: { fill: "rgba(8,20,34,0.72)", stroke: "#94a3b8", label: "#cbd5e1", glow: "rgba(148,163,184,0.26)" },
}

const EDGE_STYLE: Record<string, { color: string; dashed?: boolean }> = {
  discovered_on: { color: "#60a5fa" },
  leads_to: { color: "#22d3ee" },
  exploits: { color: "#fb7185" },
  depends_on: { color: "#fb923c" },
  confirmed_by: { color: "#34d399" },
  pending: { color: "#fbbf24", dashed: true },
}

function estimateTextLines(text: string, charsPerLine: number) {
  let lines = 0
  let current = 0
  for (const char of text) {
    if (char === "\n") {
      lines++
      current = 0
      continue
    }
    if (current >= charsPerLine) {
      lines++
      current = 0
    }
    current += /[\u4e00-\u9fa5]/.test(char) ? 1.6 : 1
  }
  if (current > 0) lines++
  return lines || 1
}

function getNodeHeight(item: Blackboard, showContent?: boolean) {
  const titleLines = Math.min(estimateTextLines(item.title, 20), 3)
  if (!showContent || !item.content) {
    const height = 33 + titleLines * 17 + NODE_FOOTER_HEIGHT
    return Math.min(Math.max(height, MIN_NODE_HEIGHT), MAX_NODE_HEIGHT)
  }
  const contentLines = estimateTextLines(item.content, 25)
  const height = 38 + titleLines * 17 + contentLines * 15 + NODE_FOOTER_HEIGHT
  return Math.max(height, MIN_NODE_HEIGHT)
}

function computeLayout(
  items: Blackboard[],
  containerWidth: number,
  containerHeight: number,
  horizontal: boolean,
  showContent?: boolean,
) {
  const heights = new Map<string, number>()
  const byLayer = new Map<number, Blackboard[]>()
  for (const item of items) {
    const rank = LAYER_RANK[item.kind] ?? 8
    const list = byLayer.get(rank) ?? []
    list.push(item)
    byLayer.set(rank, list)
    heights.set(item.id, getNodeHeight(item, showContent))
  }

  const ranks = Array.from(byLayer.keys()).sort((a, b) => a - b)
  const positions = new Map<string, { x: number; y: number }>()

  if (horizontal) {
    let currentX = PADDING
    for (let i = 0; i < ranks.length; i++) {
      const rank = ranks[i]
      const layerItems = byLayer.get(rank)!
      const maxLayerWidth = NODE_WIDTH
      const totalHeight = layerItems.reduce((sum, item) => sum + (heights.get(item.id) ?? MIN_NODE_HEIGHT), 0) + (layerItems.length - 1) * NODE_GAP
      const availableHeight = Math.max(containerHeight - PADDING * 2, NODE_WIDTH)
      const startY = PADDING + Math.max(0, (availableHeight - totalHeight) / 2)
      let currentY = startY
      layerItems.forEach((item) => {
        const h = heights.get(item.id) ?? MIN_NODE_HEIGHT
        positions.set(item.id, { x: currentX, y: currentY })
        currentY += h + NODE_GAP
      })
      currentX += maxLayerWidth + LAYER_GAP
    }
  } else {
    let currentY = PADDING
    for (let i = 0; i < ranks.length; i++) {
      const rank = ranks[i]
      const layerItems = byLayer.get(rank)!
      const maxLayerHeight = Math.max(...layerItems.map((item) => heights.get(item.id) ?? MIN_NODE_HEIGHT))
      const totalWidth = layerItems.length * NODE_WIDTH + (layerItems.length - 1) * NODE_GAP
      const availableWidth = Math.max(containerWidth - PADDING * 2, NODE_WIDTH)
      const startX = PADDING + Math.max(0, (availableWidth - totalWidth) / 2)
      layerItems.forEach((item, index) => {
        positions.set(item.id, {
          x: startX + index * (NODE_WIDTH + NODE_GAP),
          y: currentY,
        })
      })
      currentY += maxLayerHeight + LAYER_GAP
    }
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  positions.forEach((pos, id) => {
    const h = heights.get(id) ?? MIN_NODE_HEIGHT
    minX = Math.min(minX, pos.x)
    minY = Math.min(minY, pos.y)
    maxX = Math.max(maxX, pos.x + NODE_WIDTH)
    maxY = Math.max(maxY, pos.y + h)
  })

  if (!positions.size) {
    return { positions, heights, width: 0, height: 0, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } }
  }

  return {
    positions,
    heights,
    width: maxX - minX + PADDING * 2,
    height: maxY - minY + PADDING * 2,
    bounds: { minX, minY, maxX, maxY },
  }
}

function edgePath(
  source: { x: number; y: number },
  sourceHeight: number,
  target: { x: number; y: number },
  targetHeight: number,
  horizontal: boolean,
) {
  if (horizontal) {
    const sx = source.x + NODE_WIDTH
    const sy = source.y + sourceHeight / 2
    const tx = target.x
    const ty = target.y + targetHeight / 2
    const midX = (sx + tx) / 2
    return `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx + 6} ${ty}`
  }
  const sx = source.x + NODE_WIDTH / 2
  const sy = source.y + sourceHeight
  const tx = target.x + NODE_WIDTH / 2
  const ty = target.y
  const midY = (sy + ty) / 2
  return `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty - 6}`
}

function generateExportHTML(
  items: Blackboard[],
  relations: BlackboardRelation[],
  horizontal: boolean,
  showContent: boolean,
) {
  const data = {
    items: items.map((item) => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      content: item.content,
      created: item.time?.created ?? 0,
    })),
    relations: relations.map((r) => ({ source_id: r.source_id, target_id: r.target_id, kind: r.kind })),
    horizontal,
    showContent,
    layerRank: LAYER_RANK,
    nodeStyle: NODE_STYLE,
    edgeStyle: EDGE_STYLE,
    kindLabel: BLACKBOARD_KIND_LABEL,
    relationLabel: RELATION_KIND_LABEL,
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>攻击路径图</title>
  <style>
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; height: 100%; background: #060b16; color: #e5e7eb; font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; overflow: hidden; }
    body::before { content: ""; position: fixed; inset: 0; z-index: 0; pointer-events: none;
      background-image:
        radial-gradient(55% 50% at 16% 6%, rgba(34,211,238,0.10), transparent 62%),
        radial-gradient(50% 48% at 88% 94%, rgba(56,120,255,0.14), transparent 66%),
        radial-gradient(42% 36% at 74% 16%, rgba(129,90,255,0.08), transparent 70%),
        radial-gradient(rgba(148,197,255,0.14) 1px, transparent 1px);
      background-size: 100% 100%, 100% 100%, 100% 100%, 22px 22px; }
    .shell { position: relative; z-index: 1; display: flex; flex-direction: column; height: 100vh; }
    .toolbar { display: flex; align-items: center; gap: 6px; padding: 7px 12px; border-bottom: 1px solid rgba(148,197,255,0.10); background: rgba(8,18,32,0.72); backdrop-filter: blur(12px); flex-shrink: 0; }
    .toolbar input { flex: 1; min-width: 0; background: rgba(255,255,255,0.04); border: 1px solid rgba(148,197,255,0.12); border-radius: 8px; padding: 5px 10px; color: #e5e7eb; font-size: 12px; outline: none; }
    .toolbar input::placeholder { color: #64748b; }
    .toolbar input:focus { border-color: rgba(34,211,238,0.45); }
    .toolbar button { background: transparent; border: none; color: #94a3b8; padding: 5px 9px; border-radius: 7px; cursor: pointer; font-size: 11px; transition: all .15s; }
    .toolbar button:hover { background: rgba(255,255,255,0.06); color: #e2f6ff; }
    .main { position: relative; flex: 1; min-height: 0; overflow: hidden; display: flex; }
    .graph { position: relative; flex: 1; overflow: hidden; cursor: grab; }
    .graph:active { cursor: grabbing; }
    .graph svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .detail { position: absolute; bottom: 56px; left: 12px; max-width: 420px; width: calc(100% - 24px); background: rgba(8,18,32,0.9); border: 1px solid rgba(148,197,255,0.16); border-radius: 12px; padding: 12px; box-shadow: 0 18px 40px -18px rgba(0,0,0,0.95); backdrop-filter: blur(14px); display: none; z-index: 3; }
    .detail.visible { display: block; }
    .detail-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; }
    .detail-kind { font-size: 10px; color: #67e8f9; font-weight: 500; }
    .detail-title { font-size: 13px; font-weight: 600; color: #f1f9ff; margin-top: 3px; }
    .detail-content { font-size: 11px; color: #9fb8d0; margin-top: 8px; max-height: 240px; overflow: auto; white-space: pre-wrap; word-break: break-all; line-height: 1.5; }
    .detail-close { background: transparent; border: 1px solid rgba(148,197,255,0.16); color: #94a3b8; border-radius: 6px; font-size: 10px; padding: 3px 7px; cursor: pointer; }
    .detail-close:hover { color: #e2f6ff; border-color: rgba(34,211,238,0.4); }
    .legend { position: absolute; top: 12px; right: 12px; max-width: 190px; background: rgba(8,18,32,0.9); border: 1px solid rgba(148,197,255,0.16); border-radius: 12px; padding: 10px 12px; font-size: 10px; box-shadow: 0 18px 40px -18px rgba(0,0,0,0.95); backdrop-filter: blur(14px); display: none; z-index: 3; }
    .legend.visible { display: block; }
    .legend-title { font-size: 10px; font-weight: 500; color: #64748b; margin-bottom: 6px; letter-spacing: .04em; }
    .legend-row { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; color: #9fb8d0; }
    .dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
    .line { width: 16px; height: 2px; flex-shrink: 0; border-radius: 2px; }
    .status-bar { display: flex; justify-content: space-between; padding: 5px 12px; border-top: 1px solid rgba(148,197,255,0.08); font-size: 10px; color: #64748b; background: rgba(8,18,32,0.6); }
    .node-card { width: 100%; height: 100%; border-radius: 12px; padding: 8px 12px 0; display: flex; flex-direction: column; overflow: hidden; border: 1px solid; background: rgba(8,20,34,0.72); backdrop-filter: blur(10px); font-family: system-ui, sans-serif; cursor: pointer; transition: border-color .2s, box-shadow .2s; }
    .node-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .node-kind { font-size: 9px; font-weight: 600; padding: 1px 7px; border-radius: 999px; border: 1px solid; background: rgba(255,255,255,0.04); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .node-degree { font-size: 9px; color: rgba(203,225,255,0.35); white-space: nowrap; }
    .node-title { font-size: 12px; font-weight: 600; color: rgba(241,249,255,0.95); line-height: 1.35; margin-top: 6px; word-break: break-word; }
    .node-content { font-size: 11px; color: rgba(159,184,208,0.72); line-height: 1.42; margin-top: 5px; word-break: break-word; white-space: pre-wrap; }
    .node-foot { margin: 0 -12px; margin-top: auto; padding: 5px 12px; border-top: 1px solid rgba(255,255,255,0.06); display: flex; align-items: center; gap: 6px; font-size: 9px; color: rgba(159,184,208,0.55); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .node-dot { width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; }
    .zoom { position: absolute; bottom: 12px; right: 12px; display: flex; align-items: center; gap: 2px; padding: 4px 6px; border-radius: 12px; border: 1px solid rgba(148,197,255,0.14); background: rgba(8,18,32,0.82); backdrop-filter: blur(14px); box-shadow: 0 16px 36px -16px rgba(0,0,0,0.95); z-index: 3; }
    .zoom button { background: transparent; border: none; color: #94a3b8; width: 24px; height: 24px; border-radius: 7px; cursor: pointer; font-size: 13px; display: inline-flex; align-items: center; justify-content: center; }
    .zoom button:hover { background: rgba(255,255,255,0.07); color: #e2f6ff; }
    .zoom .value { min-width: 42px; text-align: center; font-size: 10px; color: #9fb8d0; font-variant-numeric: tabular-nums; }
    .zoom .divider { width: 1px; height: 16px; background: rgba(148,197,255,0.14); margin: 0 4px; }
    .zoom .layout { width: auto; padding: 0 8px; font-size: 10px; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="toolbar">
      <input type="text" id="search" placeholder="搜索节点...">
      <button id="contentBtn" onclick="toggleContent()">${showContent ? "隐藏内容" : "展示内容"}</button>
      <button id="legendBtn" onclick="toggleLegend()">图例</button>
      <button onclick="exportSvg()">导出 SVG</button>
    </div>
    <div class="main">
      <div class="graph" id="graph"><svg id="svg"></svg></div>
      <div class="legend" id="legend"></div>
      <div class="zoom">
        <button onclick="zoomBy(0.8)" title="缩小">−</button>
        <span class="value" id="zoomValue">100%</span>
        <button onclick="zoomBy(1.25)" title="放大">＋</button>
        <span class="divider"></span>
        <button class="layout" id="layoutBtn" onclick="toggleLayout()">${horizontal ? "横向" : "纵向"}</button>
        <button onclick="fitView()" title="适配">适配</button>
        <button onclick="centerView()" title="居中">居中</button>
      </div>
    </div>
    <div class="detail" id="detail">
      <div class="detail-header">
        <div>
          <div class="detail-kind" id="detail-kind"></div>
          <div class="detail-title" id="detail-title"></div>
        </div>
        <button onclick="closeDetail()">关闭</button>
      </div>
      <div class="detail-content" id="detail-content"></div>
    </div>
    <div class="status-bar">
      <span id="stat-nodes"></span>
      <span id="stat-edges"></span>
      <span id="stat-scale"></span>
    </div>
  </div>
  <script>
    const DATA = ${JSON.stringify(data)};
    const CONSTANTS = { NODE_WIDTH: 248, MIN_NODE_HEIGHT: 78, MAX_NODE_HEIGHT: 132, NODE_FOOTER_HEIGHT: 24, LAYER_GAP: 108, NODE_GAP: 26, PADDING: 64, MIN_SCALE: 0.25, MAX_SCALE: 3 };

    function estimateLines(text, charsPerLine) {
      let lines = 0, current = 0;
      for (const char of text || "") {
        if (char === "\\n") { lines++; current = 0; continue; }
        if (current >= charsPerLine) { lines++; current = 0; }
        current += /[\\u4e00-\\u9fa5]/.test(char) ? 1.6 : 1;
      }
      if (current > 0) lines++;
      return lines || 1;
    }

    function getNodeHeight(item) {
      const titleLines = Math.min(estimateLines(item.title, 20), 3);
      if (!DATA.showContent || !item.content) {
        return Math.min(Math.max(33 + titleLines * 17 + CONSTANTS.NODE_FOOTER_HEIGHT, CONSTANTS.MIN_NODE_HEIGHT), CONSTANTS.MAX_NODE_HEIGHT);
      }
      const contentLines = estimateLines(item.content, 25);
      return Math.max(38 + titleLines * 17 + contentLines * 15 + CONSTANTS.NODE_FOOTER_HEIGHT, CONSTANTS.MIN_NODE_HEIGHT);
    }

    function computeLayout(items, containerWidth, containerHeight, horizontal) {
      const heights = new Map();
      const byLayer = new Map();
      for (const item of items) {
        const rank = DATA.layerRank[item.kind] ?? 8;
        const list = byLayer.get(rank) || [];
        list.push(item);
        byLayer.set(rank, list);
        heights.set(item.id, getNodeHeight(item));
      }
      const ranks = Array.from(byLayer.keys()).sort((a, b) => a - b);
      const positions = new Map();
      if (horizontal) {
        let currentX = CONSTANTS.PADDING;
        for (const rank of ranks) {
          const layerItems = byLayer.get(rank);
          const totalHeight = layerItems.reduce((sum, item) => sum + heights.get(item.id), 0) + (layerItems.length - 1) * CONSTANTS.NODE_GAP;
          const availableHeight = Math.max(containerHeight - CONSTANTS.PADDING * 2, CONSTANTS.NODE_WIDTH);
          let currentY = CONSTANTS.PADDING + Math.max(0, (availableHeight - totalHeight) / 2);
          for (const item of layerItems) {
            positions.set(item.id, { x: currentX, y: currentY });
            currentY += heights.get(item.id) + CONSTANTS.NODE_GAP;
          }
          currentX += CONSTANTS.NODE_WIDTH + CONSTANTS.LAYER_GAP;
        }
      } else {
        let currentY = CONSTANTS.PADDING;
        for (const rank of ranks) {
          const layerItems = byLayer.get(rank);
          const maxLayerHeight = Math.max(...layerItems.map((item) => heights.get(item.id)));
          const totalWidth = layerItems.length * CONSTANTS.NODE_WIDTH + (layerItems.length - 1) * CONSTANTS.NODE_GAP;
          const availableWidth = Math.max(containerWidth - CONSTANTS.PADDING * 2, CONSTANTS.NODE_WIDTH);
          const startX = CONSTANTS.PADDING + Math.max(0, (availableWidth - totalWidth) / 2);
          layerItems.forEach((item, index) => {
            positions.set(item.id, { x: startX + index * (CONSTANTS.NODE_WIDTH + CONSTANTS.NODE_GAP), y: currentY });
          });
          currentY += maxLayerHeight + CONSTANTS.LAYER_GAP;
        }
      }
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      positions.forEach((pos, id) => {
        const h = heights.get(id);
        minX = Math.min(minX, pos.x);
        minY = Math.min(minY, pos.y);
        maxX = Math.max(maxX, pos.x + CONSTANTS.NODE_WIDTH);
        maxY = Math.max(maxY, pos.y + h);
      });
      if (!positions.size) return { positions, heights, width: 0, height: 0, bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
      return { positions, heights, width: maxX - minX + CONSTANTS.PADDING * 2, height: maxY - minY + CONSTANTS.PADDING * 2, bounds: { minX, minY, maxX, maxY } };
    }

    function edgePath(source, sourceHeight, target, targetHeight, horizontal) {
      if (horizontal) {
        const sx = source.x + CONSTANTS.NODE_WIDTH;
        const sy = source.y + sourceHeight / 2;
        const tx = target.x;
        const ty = target.y + targetHeight / 2;
        const midX = (sx + tx) / 2;
        return \`M \${sx} \${sy} C \${midX} \${sy}, \${midX} \${ty}, \${tx + 6} \${ty}\`;
      }
      const sx = source.x + CONSTANTS.NODE_WIDTH / 2;
      const sy = source.y + sourceHeight;
      const tx = target.x + CONSTANTS.NODE_WIDTH / 2;
      const ty = target.y;
      const midY = (sy + ty) / 2;
      return \`M \${sx} \${sy} C \${sx} \${midY}, \${tx} \${midY}, \${tx} \${ty - 6}\`;
    }

    let state = { scale: 1, pan: { x: 0, y: 0 }, horizontal: DATA.horizontal, showContent: DATA.showContent, query: "", selected: null, showLegend: false, dragging: false, lastPos: null };
    let layout = null;
    const graph = document.getElementById("graph");
    const svg = document.getElementById("svg");
    const detail = document.getElementById("detail");
    const legend = document.getElementById("legend");

    function renderLegend() {
      let html = '<div class="legend-title">节点类型</div>';
      for (const [kind, label] of Object.entries(DATA.kindLabel)) {
        const style = DATA.nodeStyle[kind] || DATA.nodeStyle.generic;
        html += \`<div class="legend-row"><div class="dot" style="background:\${style.stroke}"></div><span>\${label}</span></div>\`;
      }
      html += '<div class="legend-title" style="margin-top:8px">关系类型</div>';
      for (const [kind, label] of Object.entries(DATA.relationLabel)) {
        const style = DATA.edgeStyle[kind] || DATA.edgeStyle.leads_to;
        html += \`<div class="legend-row"><div class="line" style="background:\${style.color}; \${style.dashed ? 'border-top:2px dashed ' + style.color + '; background:transparent; height:0;' : ''}"></div><span>\${label}</span></div>\`;
      }
      legend.innerHTML = html;
    }

    function renderGraph() {
      const filtered = state.query
        ? DATA.items.filter((item) => item.title.toLowerCase().includes(state.query) || item.content.toLowerCase().includes(state.query))
        : DATA.items;
      layout = computeLayout(filtered, graph.clientWidth, graph.clientHeight, state.horizontal);
      const { positions, heights, bounds } = layout;

      const defs = \`<defs>\` + Object.keys(DATA.edgeStyle).map((kind) => {
        const color = DATA.edgeStyle[kind].color;
        return \`<marker id="arrow-\${kind}" markerWidth="9" markerHeight="9" refX="7.5" refY="4.5" orient="auto"><polygon points="0 0, 9 4.5, 0 9" fill="\${color}"/></marker>\`;
      }).join("") + \`</defs>\`;
      const degree = new Map();
      for (const relation of DATA.relations) {
        const source = degree.get(relation.source_id) || { in: 0, out: 0 };
        source.out++;
        degree.set(relation.source_id, source);
        const target = degree.get(relation.target_id) || { in: 0, out: 0 };
        target.in++;
        degree.set(relation.target_id, target);
      }
      let content = "";

      for (const relation of DATA.relations) {
        const source = positions.get(relation.source_id);
        const target = positions.get(relation.target_id);
        const sourceHeight = heights.get(relation.source_id);
        const targetHeight = heights.get(relation.target_id);
        if (!source || !target || !sourceHeight || !targetHeight) continue;
        const known = !!DATA.edgeStyle[relation.kind];
        const style = DATA.edgeStyle[relation.kind] || DATA.edgeStyle.leads_to;
        const dim = state.selected && relation.source_id !== state.selected && relation.target_id !== state.selected;
        const active = state.selected && !dim;
        content += \`<g opacity="\${dim ? 0.15 : 1}"><path d="\${edgePath(source, sourceHeight, target, targetHeight, state.horizontal)}" fill="none" stroke="\${style.color}" stroke-width="\${active ? 2.2 : 1.4}" stroke-opacity="\${dim ? 0.5 : 0.75}" stroke-linecap="round" stroke-dasharray="\${style.dashed ? '5 6' : ''}" style="filter:drop-shadow(0 0 4px \${style.color}66)" marker-end="url(#arrow-\${known ? relation.kind : 'leads_to'})"/></g>\`;
      }

      for (const item of filtered) {
        const pos = positions.get(item.id);
        const height = heights.get(item.id);
        if (!pos || !height) continue;
        const style = DATA.nodeStyle[item.kind] || DATA.nodeStyle.generic;
        const dim = state.query && !(item.title.toLowerCase().includes(state.query) || item.content.toLowerCase().includes(state.query));
        const selected = state.selected === item.id;
        const kindLabel = DATA.kindLabel[item.kind] || item.kind;
        const deg = degree.get(item.id) || { in: 0, out: 0 };
        const stamp = item.created
          ? new Date(item.created).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
          : "事实记录";
        const shadow = selected
          ? \`0 0 0 1px #e2f6ff, 0 0 28px \${style.glow}\`
          : \`0 12px 28px -18px rgba(0,0,0,0.95), 0 0 20px -8px \${style.glow}\`;
        const contentHtml = state.showContent && item.content ? \`<div class="node-content">\${escapeHtml(item.content)}</div>\` : "";
        content += \`<foreignObject x="\${pos.x}" y="\${pos.y}" width="\${CONSTANTS.NODE_WIDTH}" height="\${height}" class="transition-opacity" style="opacity:\${dim ? 0.25 : 1}">
          <div class="node-card" style="border-color:\${selected ? '#e2f6ff' : style.stroke + '73'}; box-shadow:\${shadow};" onclick="selectNode('\${item.id}')">
            <div class="node-head">
              <span class="node-kind" style="color:\${style.label}; border-color:\${style.stroke}80">\${kindLabel}</span>
              <span class="node-degree">出 \${deg.out} · 入 \${deg.in}</span>
            </div>
            <div class="node-title">\${escapeHtml(item.title)}</div>
            \${contentHtml}
            <div class="node-foot"><span class="node-dot" style="background:\${style.stroke}; box-shadow:0 0 6px \${style.stroke}"></span><span>\${stamp}</span></div>
          </div>
        </foreignObject>\`;
      }
      svg.innerHTML = defs + '<g id="viewport">' + content + '</g>';
      updateTransform();
      updateStats();
    }

    function updateTransform() {
      const viewport = document.getElementById("viewport");
      if (viewport) viewport.setAttribute("transform", \`translate(\${state.pan.x}, \${state.pan.y}) scale(\${state.scale})\`);
    }

    function escapeHtml(text) {
      return (text || "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m]);
    }

    function updateStats() {
      document.getElementById("stat-nodes").textContent = "节点 " + DATA.items.length;
      document.getElementById("stat-edges").textContent = "边 " + DATA.relations.length;
      document.getElementById("stat-scale").textContent = "缩放 " + Math.round(state.scale * 100) + "%";
      const zoomValue = document.getElementById("zoomValue");
      if (zoomValue) zoomValue.textContent = Math.round(state.scale * 100) + "%";
    }

    function zoomBy(factor) {
      const next = Math.min(Math.max(state.scale * factor, CONSTANTS.MIN_SCALE), CONSTANTS.MAX_SCALE);
      const ratio = next / state.scale;
      const cx = graph.clientWidth / 2;
      const cy = graph.clientHeight / 2;
      state.pan = { x: cx - (cx - state.pan.x) * ratio, y: cy - (cy - state.pan.y) * ratio };
      state.scale = next;
      updateTransform();
      updateStats();
    }

    function centerView() {
      if (!layout || !layout.width || !layout.height) return;
      const legendWidth = state.showLegend ? 190 : 0;
      const visibleCenterX = (graph.clientWidth - legendWidth) / 2;
      const visibleCenterY = graph.clientHeight / 2;
      const contentCenterX = (layout.bounds.minX + layout.bounds.maxX) / 2;
      const contentCenterY = (layout.bounds.minY + layout.bounds.maxY) / 2;
      state.pan = { x: visibleCenterX - contentCenterX * state.scale, y: visibleCenterY - contentCenterY * state.scale };
      updateTransform();
    }

    function fitView() {
      if (!layout || !layout.width || !layout.height) return;
      const legendWidth = state.showLegend ? 180 : 0;
      const cw = Math.max(graph.clientWidth - legendWidth - 32, CONSTANTS.NODE_WIDTH);
      const ch = Math.max(graph.clientHeight - 88, CONSTANTS.MIN_NODE_HEIGHT);
      const s = Math.min(cw / layout.width, ch / layout.height, 1) * 0.95;
      const visibleCenterX = (graph.clientWidth - legendWidth) / 2;
      const visibleCenterY = graph.clientHeight / 2;
      const contentCenterX = (layout.bounds.minX + layout.bounds.maxX) / 2;
      const contentCenterY = (layout.bounds.minY + layout.bounds.maxY) / 2;
      state.scale = s;
      state.pan = { x: visibleCenterX - contentCenterX * s, y: visibleCenterY - contentCenterY * s };
      updateTransform();
      updateStats();
    }

    function selectNode(id) {
      state.selected = state.selected === id ? null : id;
      const item = DATA.items.find((i) => i.id === id);
      if (item && state.selected) {
        const related = DATA.relations
          .filter((r) => r.source_id === id || r.target_id === id)
          .map((r) => {
            const direction = r.source_id === id ? "->" : "<-"
            const otherID = r.source_id === id ? r.target_id : r.source_id
            const other = DATA.items.find((i) => i.id === otherID)
            const label = DATA.relationLabel[r.kind] || r.kind
            return direction + " " + (other ? other.title : otherID) + " (" + label + ")"
          })
          .join("\\n")
        document.getElementById("detail-kind").textContent = DATA.kindLabel[item.kind] || item.kind;
        document.getElementById("detail-title").textContent = item.title;
        document.getElementById("detail-content").textContent = (item.content || "暂无内容") + (related ? "\\n\\n关联关系：\\n" + related : "");
        detail.classList.add("visible");
      } else {
        detail.classList.remove("visible");
      }
      renderGraph();
    }

    function closeDetail() {
      state.selected = null;
      detail.classList.remove("visible");
      renderGraph();
    }

    function toggleLayout() {
      state.horizontal = !state.horizontal;
      document.getElementById("layoutBtn").textContent = state.horizontal ? "横向" : "纵向";
      renderGraph();
      fitView();
    }

    function toggleContent() {
      state.showContent = !state.showContent;
      document.getElementById("contentBtn").textContent = state.showContent ? "隐藏内容" : "展示内容";
      renderGraph();
      fitView();
    }

    function toggleLegend() {
      state.showLegend = !state.showLegend;
      legend.classList.toggle("visible", state.showLegend);
      document.getElementById("legendBtn").textContent = state.showLegend ? "隐藏图例" : "图例";
      renderGraph();
      fitView();
    }

    function exportSvg() {
      const blob = new Blob([svg.outerHTML], { type: "image/svg+xml" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "attack-path.svg";
      a.click();
      URL.revokeObjectURL(url);
    }

    document.getElementById("search").addEventListener("input", (e) => {
      state.query = e.target.value.trim().toLowerCase();
      renderGraph();
    });

    graph.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = graph.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const delta = -e.deltaY * 0.001;
      const nextScale = Math.min(Math.max(state.scale * (1 + delta), CONSTANTS.MIN_SCALE), CONSTANTS.MAX_SCALE);
      const ratio = nextScale / state.scale;
      state.pan = { x: cx - (cx - state.pan.x) * ratio, y: cy - (cy - state.pan.y) * ratio };
      state.scale = nextScale;
      updateTransform();
      updateStats();
    });

    graph.addEventListener("pointerdown", (e) => {
      if (e.target.closest("[data-node]") || e.target.closest(".node-card")) return;
      state.dragging = true;
      state.lastPos = { x: e.clientX, y: e.clientY };
      graph.setPointerCapture(e.pointerId);
    });

    graph.addEventListener("pointermove", (e) => {
      if (!state.dragging || !state.lastPos) return;
      const dx = e.clientX - state.lastPos.x;
      const dy = e.clientY - state.lastPos.y;
      state.pan = { x: state.pan.x + dx, y: state.pan.y + dy };
      state.lastPos = { x: e.clientX, y: e.clientY };
      updateTransform();
    });

    graph.addEventListener("pointerup", (e) => {
      state.dragging = false;
      state.lastPos = null;
    });

    window.addEventListener("resize", () => { renderGraph(); fitView(); });

    renderLegend();
    renderGraph();
    fitView();
  </script>
</body>
</html>`
}

function suggestRelations(items: Blackboard[]) {
  const byLayer = new Map<number, Blackboard[]>()
  for (const item of items) {
    const rank = LAYER_RANK[item.kind] ?? 8
    const list = byLayer.get(rank) ?? []
    list.push(item)
    byLayer.set(rank, list)
  }

  const ranks = Array.from(byLayer.keys()).sort((a, b) => a - b)
  const pairs: { source_id: string; target_id: string }[] = []
  for (let i = 0; i < ranks.length - 1; i++) {
    const left = byLayer.get(ranks[i])!
    const right = byLayer.get(ranks[i + 1])!
    const max = Math.max(left.length, right.length)
    for (let j = 0; j < max; j++) {
      const source = left[Math.min(j, left.length - 1)]
      const target = right[Math.min(j, right.length - 1)]
      if (source.id !== target.id) pairs.push({ source_id: source.id, target_id: target.id })
    }
  }
  return pairs
}

export function AttackPathPanel() {
  const sync = useSync()
  const sdk = useSDK()
  const language = useLanguage()
  const params = useParams()
  const sessionID = () => params.id ?? ""

  createEffect(() => {
    const id = sessionID()
    if (!id) return
    void sync.session.blackboard(id)
    void sync.session.blackboardRelation(id)
  })

  const [query, setQuery] = createSignal("")
  const [selectedNodeID, setSelectedNodeID] = createSignal<string | null>(null)
  const [autoConnected, setAutoConnected] = createSignal(false)
  const [edgeSourceID, setEdgeSourceID] = createSignal<string | null>(null)
  const [showLegend, setShowLegend] = createSignal(false)
  const [showContent, setShowContent] = createSignal(false)
  const [horizontal, setHorizontal] = createSignal(false)
  const [relationKind, setRelationKind] = createSignal<string>("leads_to")
  const [scale, setScale] = createSignal(1)
  const [pan, setPan] = createSignal({ x: 0, y: 0 })
  const [dragging, setDragging] = createSignal(false)
  const [containerSize, setContainerSize] = createSignal({ width: 800, height: 600 })

  let containerRef: HTMLDivElement | undefined
  let svgRef: SVGSVGElement | undefined
  let legendRef: HTMLDivElement | undefined
  let resizeObserver: ResizeObserver | undefined

  onMount(() => {
    if (!containerRef) return
    const update = () => {
      setContainerSize({ width: containerRef!.clientWidth, height: containerRef!.clientHeight })
    }
    update()
    resizeObserver = new ResizeObserver(update)
    resizeObserver.observe(containerRef)
    const timer = setTimeout(() => {
      update()
      fitView()
    }, 100)
    onCleanup(() => {
      resizeObserver?.disconnect()
      clearTimeout(timer)
    })
  })

  const legendWidth = createMemo(() => {
    if (!showLegend()) return 0
    return legendRef?.clientWidth ?? 220
  })

  const items = createMemo(() => {
    const id = sessionID()
    if (!id) return [] as Blackboard[]
    return (sync.data.blackboard[id] ?? []) as Blackboard[]
  })

  const relations = createMemo(() => {
    const id = sessionID()
    if (!id) return [] as BlackboardRelation[]
    return (sync.data.blackboard_relation[id] ?? []) as BlackboardRelation[]
  })

  const filteredItems = createMemo(() => {
    const q = query().trim().toLowerCase()
    if (!q) return items()
    return items().filter(
      (item) => item.title.toLowerCase().includes(q) || item.content.toLowerCase().includes(q),
    )
  })

  const layout = createMemo(() =>
    computeLayout(filteredItems(), containerSize().width, containerSize().height, horizontal(), showContent()),
  )

  const itemByID = createMemo(() => {
    const map = new Map<string, Blackboard>()
    for (const item of items()) map.set(item.id, item)
    return map
  })

  const selectedNode = createMemo(() => {
    const id = selectedNodeID()
    if (!id) return null
    return itemByID().get(id) ?? null
  })

  const selectedRelations = createMemo(() => {
    const id = selectedNodeID()
    if (!id)
      return [] as { relation: BlackboardRelation; direction: "in" | "out"; other: Blackboard | undefined }[]
    return relations()
      .reduce(
        (acc, relation) => {
          if (relation.source_id === id)
            acc.push({ relation, direction: "out" as const, other: itemByID().get(relation.target_id) })
          if (relation.target_id === id)
            acc.push({ relation, direction: "in" as const, other: itemByID().get(relation.source_id) })
          return acc
        },
        [] as { relation: BlackboardRelation; direction: "in" | "out"; other: Blackboard | undefined }[],
      )
      .sort((a, b) => (a.direction === "out" ? -1 : 1))
  })

  const degrees = createMemo(() => {
    const map = new Map<string, { in: number; out: number }>()
    for (const relation of relations()) {
      const source = map.get(relation.source_id) ?? { in: 0, out: 0 }
      source.out++
      map.set(relation.source_id, source)
      const target = map.get(relation.target_id) ?? { in: 0, out: 0 }
      target.in++
      map.set(relation.target_id, target)
    }
    return map
  })

  const stats = createMemo(() => {
    const nodes = filteredItems().length
    const edges = relations().length
    const pending = relations().filter((r) => r.kind === "pending").length
    return { nodes, edges, pending }
  })

  function fitView() {
    const { width, height, bounds } = layout()
    if (!width || !height) return
    const lw = legendWidth()
    const cw = Math.max(containerSize().width - lw - 32, NODE_WIDTH)
    const ch = Math.max(containerSize().height - 88, MIN_NODE_HEIGHT)
    const s = Math.min(cw / width, ch / height, 1) * 0.95
    const visibleCenterX = (containerSize().width - lw) / 2
    const visibleCenterY = containerSize().height / 2
    const contentCenterX = (bounds.minX + bounds.maxX) / 2
    const contentCenterY = (bounds.minY + bounds.maxY) / 2
    const x = visibleCenterX - contentCenterX * s
    const y = visibleCenterY - contentCenterY * s
    setScale(s)
    setPan({ x, y })
  }

  function centerView() {
    const { width, height, bounds } = layout()
    if (!width || !height) return
    const lw = legendWidth()
    const visibleCenterX = (containerSize().width - lw) / 2
    const visibleCenterY = containerSize().height / 2
    const contentCenterX = (bounds.minX + bounds.maxX) / 2
    const contentCenterY = (bounds.minY + bounds.maxY) / 2
    setPan({ x: visibleCenterX - contentCenterX * scale(), y: visibleCenterY - contentCenterY * scale() })
  }

  function handleWheel(e: WheelEvent) {
    e.preventDefault()
    if (!containerRef) return
    const rect = containerRef.getBoundingClientRect()
    const cx = e.clientX - rect.left
    const cy = e.clientY - rect.top
    const delta = -e.deltaY * 0.001
    const nextScale = Math.min(Math.max(scale() * (1 + delta), MIN_SCALE), MAX_SCALE)
    const ratio = nextScale / scale()
    setPan((p) => ({ x: cx - (cx - p.x) * ratio, y: cy - (cy - p.y) * ratio }))
    setScale(nextScale)
  }

  function zoomBy(factor: number) {
    const next = Math.min(Math.max(scale() * factor, MIN_SCALE), MAX_SCALE)
    const ratio = next / scale()
    const cx = containerSize().width / 2
    const cy = containerSize().height / 2
    setPan((p) => ({ x: cx - (cx - p.x) * ratio, y: cy - (cy - p.y) * ratio }))
    setScale(next)
  }

  function handlePointerDown(e: PointerEvent) {
    if (e.button !== 0) return
    const target = e.target as Element
    if (target.closest("[data-node]")) return
    if (target !== containerRef && target.closest("svg") !== svgRef) return
    setDragging(true)
    const start = { x: e.clientX, y: e.clientY }
    const origin = pan()

    function move(ev: PointerEvent) {
      setPan({
        x: origin.x + (ev.clientX - start.x),
        y: origin.y + (ev.clientY - start.y),
      })
    }

    function up() {
      setDragging(false)
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
    }

    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  function handleNodeClick(id: string) {
    if (edgeSourceID()) {
      if (edgeSourceID() === id) {
        setEdgeSourceID(null)
        return
      }
      if (edgeSourceID() === "pending") {
        setEdgeSourceID(id)
        return
      }
      createRelation(edgeSourceID()!, id)
      return
    }
    setSelectedNodeID(id)
  }

  async function createRelation(sourceID: string, targetID: string) {
    const id = sessionID()
    if (!id) return
    try {
      await sdk.client.session.createBlackboardRelation({
        sessionID: id,
        source_id: sourceID,
        target_id: targetID,
        kind: relationKind() as BlackboardRelation["kind"],
        confidence: 100,
      })
      setEdgeSourceID(null)
      showToast({ variant: "success", title: "关系已创建" })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "创建关系失败", description: message })
    }
  }

  async function deleteRelation(relationID: string) {
    const id = sessionID()
    if (!id) return
    try {
      await sdk.client.session.deleteBlackboardRelation({ sessionID: id, relationID })
      showToast({ variant: "success", title: "关系已删除" })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "删除关系失败", description: message })
    }
  }

  function refresh() {
    const id = sessionID()
    if (!id) return
    void sync.session.blackboard(id)
    void sync.session.blackboardRelation(id)
  }

  function exportHTML() {
    const html = generateExportHTML(items(), relations(), horizontal(), showContent())
    const blob = new Blob([html], { type: "text/html;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `attack-path-${DateTime.now().toFormat("yyyyMMdd-HHmmss")}.html`
    a.click()
    URL.revokeObjectURL(url)
    showToast({ variant: "success", title: "已导出 HTML" })
  }

  async function autoConnect() {
    const id = sessionID()
    if (!id) return
    const existing = new Set(relations().map((r) => `${r.source_id}->${r.target_id}`))
    const pairs = suggestRelations(items()).filter((p) => !existing.has(`${p.source_id}->${p.target_id}`))
    if (pairs.length === 0) {
      showToast({ variant: "success", title: "暂无可补全关系" })
      return
    }
    try {
      await Promise.all(
        pairs.map((p) =>
          sdk.client.session.createBlackboardRelation({
            sessionID: id,
            source_id: p.source_id,
            target_id: p.target_id,
            kind: "pending",
            confidence: 50,
          }),
        ),
      )
      setAutoConnected(true)
      refresh()
      showToast({ variant: "success", title: `已自动创建 ${pairs.length} 条待确认关系` })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "自动连线失败", description: message })
    }
  }

  createEffect(() => {
    const id = sessionID()
    if (!id) return
    if (autoConnected()) return
    if (items().length > 0 && relations().length === 0) {
      queueMicrotask(() => {
        setAutoConnected(true)
        void autoConnect()
      })
    }
  })

  createEffect(() => {
    if (filteredItems().length === 0) return
    containerSize()
    legendWidth()
    horizontal()
    queueMicrotask(fitView)
  })

  onCleanup(() => {
    setDragging(false)
  })

  const transform = createMemo(() => `translate(${pan().x}px, ${pan().y}px) scale(${scale()})`)

  return (
    <div class="flex flex-col h-full overflow-visible bg-surface-base">
      <div class="flex items-center gap-2 px-2 py-1.5 border-b border-white/5">
        <div class="relative flex-1 min-w-0">
          <input
            type="text"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            placeholder="搜索节点…"
            class="w-full bg-white/[0.04] border border-white/10 rounded-lg pl-2.5 pr-2 py-1 text-11 text-text-base placeholder:text-text-weaker outline-none transition-colors focus:border-cyan-400/40"
          />
        </div>
        <IconButton title="刷新" variant="ghost" size="small" icon="refresh" onClick={refresh} />
        <IconButton
          title={edgeSourceID() ? "取消连边" : "连边模式"}
          variant={edgeSourceID() ? "primary" : "ghost"}
          size="small"
          icon="branch"
          onClick={() => setEdgeSourceID((prev) => (prev ? null : "pending"))}
        />
        <IconButton title="自动连线" variant="ghost" size="small" icon="plus" onClick={autoConnect} />
        <button
          type="button"
          title={showContent() ? "隐藏内容" : "展示内容"}
          class="inline-flex items-center justify-center px-2 py-1 rounded-md text-11 transition-colors cursor-pointer"
          classList={{
            "text-cyan-200 bg-cyan-400/10 border border-cyan-400/25": showContent(),
            "text-text-weak border border-transparent hover:text-text-base hover:bg-white/[0.06]": !showContent(),
          }}
          onClick={() => setShowContent((prev) => !prev)}
        >
          {language.t("session.attackPath.showContent")}
        </button>
        <IconButton title="图例" variant="ghost" size="small" icon="help" onClick={() => setShowLegend((prev) => !prev)} />
        <IconButton title="导出 HTML" variant="ghost" size="small" icon="download" onClick={exportHTML} />
      </div>

      <Show when={edgeSourceID() === "pending"}>
        <div class="px-2 py-1.5 bg-primary-base/10 border-b border-border-base text-11 text-text-base">
          请选择源节点，然后选择目标节点
        </div>
      </Show>

      <div
        ref={containerRef}
        class="relative flex-1 overflow-hidden select-none"
        classList={{ "cursor-grab": !dragging(), "cursor-grabbing": dragging() }}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
      >
        <div
          class="pointer-events-none absolute inset-0"
          style={{
            "background-image":
              "radial-gradient(55% 50% at 16% 6%, rgba(34,211,238,0.10), transparent 62%), radial-gradient(50% 48% at 88% 94%, rgba(56,120,255,0.14), transparent 66%), radial-gradient(42% 36% at 74% 16%, rgba(129,90,255,0.08), transparent 70%), radial-gradient(rgba(148,197,255,0.14) 1px, transparent 1px)",
            "background-size": "100% 100%, 100% 100%, 100% 100%, 22px 22px",
          }}
        />

        <Show when={filteredItems().length === 0}>
          <div class="absolute inset-0 flex flex-col items-center justify-center text-slate-500 text-13-regular gap-2">
            <span>暂无事实节点</span>
            <span class="text-11">在「摘要」Tab 中添加事实后，攻击路径会自动渲染</span>
          </div>
        </Show>

        <svg
          ref={svgRef}
          class="absolute inset-0 w-full h-full"
          style={{ transform: transform(), "transform-origin": "0 0", overflow: "visible" }}
        >
          <defs>
            <For each={Object.entries(EDGE_STYLE)}>
              {([kind, style]) => (
                <marker id={`arrow-${kind}`} markerWidth="9" markerHeight="9" refX="7.5" refY="4.5" orient="auto">
                  <polygon points="0 0, 9 4.5, 0 9" fill={style.color} />
                </marker>
              )}
            </For>
          </defs>

          <For each={relations()}>
            {(relation) => {
              const source = layout().positions.get(relation.source_id)
              const target = layout().positions.get(relation.target_id)
              const sourceHeight = layout().heights.get(relation.source_id)
              const targetHeight = layout().heights.get(relation.target_id)
              if (!source || !target || !sourceHeight || !targetHeight) return null
              const style = EDGE_STYLE[relation.kind] ?? EDGE_STYLE.leads_to
              const marker = EDGE_STYLE[relation.kind] ? relation.kind : "leads_to"
              const selected = selectedNodeID()
              const dim = selected && relation.source_id !== selected && relation.target_id !== selected
              const active = selected && !dim
              return (
                <g opacity={dim ? 0.15 : 1} class="transition-opacity duration-200">
                  <path
                    d={edgePath(source, sourceHeight, target, targetHeight, horizontal())}
                    fill="none"
                    stroke={style.color}
                    stroke-width={active ? 2.2 : 1.4}
                    stroke-opacity={dim ? 0.5 : 0.75}
                    stroke-linecap="round"
                    stroke-dasharray={style.dashed ? "5 6" : undefined}
                    style={{ filter: `drop-shadow(0 0 4px ${style.color}66)` }}
                    marker-end={`url(#arrow-${marker})`}
                  />
                </g>
              )
            }}
          </For>

          <For each={filteredItems()}>
            {(item) => {
              const pos = layout().positions.get(item.id)
              const height = layout().heights.get(item.id)
              if (!pos || !height) return null
              const style = NODE_STYLE[item.kind] ?? NODE_STYLE.generic
              const dim = query() && !filteredItems().includes(item)
              const selected = selectedNodeID() === item.id
              const sourceActive = edgeSourceID() === item.id
              const degree = degrees().get(item.id)
              return (
                <foreignObject
                  data-node
                  x={pos.x}
                  y={pos.y}
                  width={NODE_WIDTH}
                  height={height}
                  class="transition-opacity duration-200"
                  classList={{ "opacity-25": !!dim }}
                >
                  <div
                    class="w-full h-full flex flex-col overflow-hidden rounded-xl border px-3 pt-2 backdrop-blur-md pointer-events-auto cursor-pointer transition-[box-shadow,border-color] duration-200"
                    style={{
                      "background-color": style.fill,
                      "border-color": selected || sourceActive ? "#e2f6ff" : `${style.stroke}73`,
                      "box-shadow":
                        selected || sourceActive
                          ? `0 0 0 1px #e2f6ff, 0 0 28px ${style.glow}`
                          : `0 12px 28px -18px rgba(0,0,0,0.95), 0 0 20px -8px ${style.glow}`,
                    }}
                    onClick={() => handleNodeClick(item.id)}
                    title={item.content}
                  >
                    <div class="flex items-center justify-between gap-2">
                      <span
                        class="text-[9px] font-semibold leading-none px-1.5 py-0.5 rounded-full border whitespace-nowrap truncate"
                        style={{
                          color: style.label,
                          "border-color": `${style.stroke}80`,
                          "background-color": "rgba(255,255,255,0.04)",
                        }}
                      >
                        {BLACKBOARD_KIND_LABEL[item.kind] ?? item.kind}
                      </span>
                      <span class="text-[9px] leading-none text-white/35 whitespace-nowrap">
                        出 {degree?.out ?? 0} · 入 {degree?.in ?? 0}
                      </span>
                    </div>
                    <div class="mt-1.5 text-[12px] font-semibold text-white/95 leading-[1.35] break-words">
                      {item.title}
                    </div>
                    <Show when={showContent() && item.content}>
                      <div class="mt-1 text-[11px] text-slate-300/70 leading-[1.42] break-words whitespace-pre-wrap">
                        {item.content}
                      </div>
                    </Show>
                    <div class="-mx-3 mt-auto flex items-center gap-1.5 border-t border-white/[0.06] px-3 py-1.5 text-[9px] text-slate-400/60 whitespace-nowrap overflow-hidden text-ellipsis">
                      <span
                        class="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                        style={{ "background-color": style.stroke, "box-shadow": `0 0 6px ${style.stroke}` }}
                      />
                      <span class="truncate">
                        {item.time?.created
                          ? DateTime.fromMillis(item.time.created).toFormat("MM-dd HH:mm")
                          : "事实记录"}
                      </span>
                    </div>
                  </div>
                </foreignObject>
              )
            }}
          </For>
        </svg>

        <Show when={showLegend()}>
          <div ref={legendRef} class="absolute top-2 right-2 max-w-[190px] bg-[rgba(8,18,32,0.9)] backdrop-blur-xl border border-sky-300/15 rounded-xl p-2.5 text-[10px] shadow-[0_18px_40px_-18px_rgba(0,0,0,0.95)]">
            <div class="text-11-medium text-slate-500 mb-1.5">节点类型</div>
            <div class="grid grid-cols-2 gap-x-2 gap-y-1">
              <For each={Object.entries(BLACKBOARD_KIND_LABEL)}>
                {([kind, label]) => {
                  const style = NODE_STYLE[kind] ?? NODE_STYLE.generic
                  return (
                    <div class="flex items-center gap-1.5">
                      <span
                        class="inline-block w-1.5 h-1.5 rounded-full"
                        style={{ "background-color": style.stroke, "box-shadow": `0 0 6px ${style.stroke}` }}
                      />
                      <span class="text-slate-300/80">{label}</span>
                    </div>
                  )
                }}
              </For>
            </div>
            <div class="text-11-medium text-slate-500 mt-2.5 mb-1.5">关系类型</div>
            <div class="grid grid-cols-2 gap-x-2 gap-y-1">
              <For each={Object.entries(RELATION_KIND_LABEL)}>
                {([kind, label]) => {
                  const style = EDGE_STYLE[kind] ?? EDGE_STYLE.leads_to
                  return (
                    <div class="flex items-center gap-1.5">
                      <span
                        class="inline-block w-3 h-0.5 rounded"
                        style={{
                          "background-color": style.dashed ? "transparent" : style.color,
                          "border-top": style.dashed ? `1px dashed ${style.color}` : undefined,
                        }}
                      />
                      <span class="text-slate-300/80">{label}</span>
                    </div>
                  )
                }}
              </For>
            </div>
          </div>
        </Show>

        <Show when={selectedNode()}>
          {(node) => (
            <div class="absolute bottom-14 left-2 max-w-lg w-[calc(100%-1rem)] bg-[rgba(8,18,32,0.9)] backdrop-blur-xl border border-sky-300/15 rounded-xl p-3 shadow-[0_18px_40px_-18px_rgba(0,0,0,0.95)]">
              <div class="flex items-start justify-between gap-2">
                <div>
                  <div class="text-[10px] font-medium text-cyan-300/90">
                    {BLACKBOARD_KIND_LABEL[node().kind] ?? node().kind}
                  </div>
                  <div class="text-13-semibold text-white/95 mt-0.5">{node().title}</div>
                </div>
                <IconButton
                  title="关闭"
                  variant="ghost"
                  size="small"
                  icon="close-small"
                  onClick={() => setSelectedNodeID(null)}
                />
              </div>
              <div class="text-11 text-slate-300/80 mt-1 max-h-64 overflow-auto whitespace-pre-wrap leading-[1.5]">
                {node().content}
              </div>
              <Show when={selectedRelations().length > 0}>
                <div class="mt-2 pt-2 border-t border-white/[0.06]">
                  <div class="text-[10px] font-medium text-slate-500 mb-1">关联关系</div>
                  <div class="max-h-28 overflow-auto space-y-1">
                    <For each={selectedRelations()}>
                      {(rel) => (
                        <div class="flex items-center justify-between gap-2 text-[10px]">
                          <span class="text-slate-300/80 truncate">
                            {rel.direction === "out" ? "→" : "←"} {RELATION_KIND_LABEL[rel.relation.kind]}
                            {" "}("{rel.other?.title ?? "?"}")
                          </span>
                          <IconButton
                            title="删除关系"
                            variant="ghost"
                            size="small"
                            icon="trash"
                            iconSize="small"
                            onClick={() => deleteRelation(rel.relation.id)}
                          />
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
              <div class="mt-2 text-[10px] text-slate-500">
                {node().time
                  ? DateTime.fromMillis(node().time!.created).toFormat("yyyy-MM-dd HH:mm")
                  : ""}
              </div>
            </div>
          )}
        </Show>

        <div class="absolute bottom-2 right-2 flex items-center gap-1 px-2 py-1 rounded-xl bg-[rgba(8,18,32,0.85)] backdrop-blur-xl border border-sky-300/15 shadow-[0_16px_36px_-16px_rgba(0,0,0,0.95)]">
          <button
            type="button"
            title="缩小"
            class="inline-flex items-center justify-center w-6 h-6 rounded-lg text-slate-400 hover:text-cyan-100 hover:bg-white/[0.07] transition-colors cursor-pointer"
            onClick={() => zoomBy(0.8)}
          >
            −
          </button>
          <span class="min-w-[42px] text-center text-[10px] text-slate-300/80 tabular-nums">
            {(scale() * 100).toFixed(0)}%
          </span>
          <button
            type="button"
            title="放大"
            class="inline-flex items-center justify-center w-6 h-6 rounded-lg text-slate-400 hover:text-cyan-100 hover:bg-white/[0.07] transition-colors cursor-pointer"
            onClick={() => zoomBy(1.25)}
          >
            ＋
          </button>
          <span class="inline-block w-px h-4 bg-sky-300/15 mx-1" />
          <button
            type="button"
            title={horizontal() ? "切换为纵向" : "切换为横向"}
            class="inline-flex items-center justify-center px-2 h-6 rounded-lg text-[10px] text-slate-300/80 hover:text-cyan-100 hover:bg-white/[0.07] transition-colors cursor-pointer"
            onClick={() => setHorizontal((prev) => !prev)}
          >
            {horizontal() ? "横向" : "纵向"}
          </button>
          <button
            type="button"
            title="适配全部节点"
            class="inline-flex items-center justify-center px-2 h-6 rounded-lg text-[10px] text-slate-300/80 hover:text-cyan-100 hover:bg-white/[0.07] transition-colors cursor-pointer"
            onClick={fitView}
          >
            适配
          </button>
          <button
            type="button"
            title="居中显示"
            class="inline-flex items-center justify-center px-2 h-6 rounded-lg text-[10px] text-slate-300/80 hover:text-cyan-100 hover:bg-white/[0.07] transition-colors cursor-pointer"
            onClick={centerView}
          >
            居中
          </button>
        </div>
      </div>

      <Show when={edgeSourceID() && edgeSourceID() !== "pending"}>
        <div class="px-2 py-1.5 border-t border-border-base bg-surface-base flex items-center gap-2">
          <span class="text-11 text-text-weak">边类型：</span>
          <select
            value={relationKind()}
            onChange={(e) => setRelationKind(e.currentTarget.value)}
            class="bg-surface-base-hover rounded px-2 py-1 text-11 text-text-base outline-none"
          >
            <For each={Object.entries(RELATION_KIND_LABEL)}>
              {([kind, label]) => <option value={kind}>{label}</option>}
            </For>
          </select>
          <button
            type="button"
            class="ml-auto text-11 text-text-weak hover:text-text-base"
            onClick={() => setEdgeSourceID(null)}
          >
            取消
          </button>
        </div>
      </Show>

      <div class="flex items-center justify-between px-2 py-1 border-t border-white/5 bg-[rgba(8,18,32,0.6)] text-[10px] text-slate-500">
        <span>节点 {stats().nodes}</span>
        <span>边 {stats().edges}</span>
        <span>缩放 {(scale() * 100).toFixed(0)}%</span>
        <span>待确认 {stats().pending}</span>
      </div>
    </div>
  )
}
