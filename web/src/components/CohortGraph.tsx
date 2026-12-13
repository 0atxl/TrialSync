/*
 * Interaction and rendering structure adapted from Quartz Community Graph (MIT):
 * https://github.com/quartz-community/graph
 * TrialSync supplies its own patient nodes, exact FAISS edges, and analytical semantics.
 */
import { useEffect, useRef, useState } from 'react'
import {
  drag,
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  select,
  zoom,
  zoomIdentity,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
  type ZoomTransform,
} from 'd3'
import type { Graphics as PixiGraphics, Text as PixiText } from 'pixi.js'
import { Maximize2, Minimize2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'

export type CohortGraphNode = {
  id: string
  label: string
  kind: 'workspace' | 'reference'
  clusterLabel: string | null
  isNoise: boolean
  x?: number
  y?: number
}

export type CohortGraphEdge = {
  source: string
  target: string
  rank: number
}

type GraphMode = 'similarity' | 'landscape'
type SimNode = CohortGraphNode & SimulationNodeDatum
type SimLink = SimulationLinkDatum<SimNode> & { rank: number }

const colors = ['#2d6d73', '#a7783e', '#755f8f', '#4f7d5d', '#a15f68', '#507394']

function stableNumber(value: string) {
  let hash = 2166136261
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function cssColor(name: string, fallback: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  if (!value) return fallback
  const sample = document.createElement('span')
  sample.style.color = value
  sample.style.position = 'fixed'
  sample.style.visibility = 'hidden'
  document.body.appendChild(sample)
  const resolved = getComputedStyle(sample).color
  sample.remove()
  return resolved || fallback
}

function graphColor(node: CohortGraphNode, labels: string[]) {
  if (node.kind === 'workspace') return '#226a6d'
  if (node.isNoise || !node.clusterLabel) return '#9aa7a7'
  return colors[Math.max(0, labels.indexOf(node.clusterLabel)) % colors.length]
}

function compactGraphLabel(label: string) {
  return label.replace(/^Participant\s+(\d+)$/i, 'P$1')
}

export function CohortGraph({
  mode,
  nodes,
  edges,
  selectedId,
  expanded,
  onToggleExpanded,
  onSelect,
  onPreview,
}: {
  mode: GraphMode
  nodes: CohortGraphNode[]
  edges: CohortGraphEdge[]
  selectedId: string | null
  expanded: boolean
  onToggleExpanded: () => void
  onSelect: (id: string) => void
  onPreview?: (id: string) => Promise<CohortGraphEdge[]>
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  const controlsRef = useRef<{ zoomBy: (factor: number) => void; fit: () => void; reset: () => void } | null>(null)
  const [themeVersion, setThemeVersion] = useState(0)

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeVersion((version) => version + 1))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const host = hostRef.current
    if (!host || !nodes.length) return
    let disposed = false
    let cleanup = () => {}

    const setup = async () => {
      const { Application, Container, Graphics, Text, TextStyle } = await import('pixi.js')
      if (disposed) return
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const app = new Application()
      let width = Math.max(320, host.clientWidth)
      let height = Math.max(mode === 'similarity' ? 430 : 480, host.clientHeight)
      await app.init({ width, height, antialias: true, backgroundAlpha: 0, resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true })
      if (disposed) { app.destroy(true); return }
      host.replaceChildren(app.canvas)
      app.canvas.className = 'cohort-graph-canvas'
      app.canvas.setAttribute('role', 'img')
      app.canvas.setAttribute('aria-label', mode === 'similarity'
        ? `Patient network containing ${nodes.length} records. Use the nearest-record list beside the graph for keyboard review.`
        : `Atlas containing ${nodes.length} patient and reference records. Use Browse reference records for keyboard selection.`)

      const stage = new Container()
      const linkLayer = new Container()
      const nodeLayer = new Container()
      const labelLayer = new Container()
      stage.addChild(linkLayer, nodeLayer, labelLayer)
      app.stage.addChild(stage)

      const pageInk = cssColor('--ink', '#172a2c')
      const pageSurface = cssColor('--surface', '#ffffff')
      const pageLine = cssColor('--line', '#d9e0df')
      const clusterLabels = Array.from(new Set(nodes.map((node) => node.clusterLabel).filter((value): value is string => Boolean(value)))).sort()
      const simNodes: SimNode[] = nodes.map((node, index) => {
        if (mode === 'landscape') return { ...node }
        const angle = (stableNumber(node.id) % 360) * Math.PI / 180
        const radius = node.id === selectedId ? 0 : 70 + (stableNumber(`${node.id}:radius`) % 150)
        return { ...node, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, index }
      })
      const byId = new Map(simNodes.map((node) => [node.id, node]))
      const simLinks: SimLink[] = edges.flatMap((edge) => {
        const source = byId.get(edge.source)
        const target = byId.get(edge.target)
        return source && target ? [{ source, target, rank: edge.rank }] : []
      })
      const adjacency = new Map<string, Set<string>>()
      for (const node of simNodes) adjacency.set(node.id, new Set([node.id]))
      for (const link of simLinks) {
        const source = (link.source as SimNode).id
        const target = (link.target as SimNode).id
        adjacency.get(source)?.add(target)
        adjacency.get(target)?.add(source)
      }

      let transform: ZoomTransform = zoomIdentity
      let hoveredId: string | null = null
      let hoverTimer: number | null = null
      let previewRequest = 0
      let previewLinks: SimLink[] = []
      let dragging = false
      let movedDuringDrag = false
      let simulation: ReturnType<typeof forceSimulation<SimNode>> | null = null
      const nodeGraphics = new Map<string, { shape: PixiGraphics; label: PixiText }>()
      const linkGraphics: Array<{ data: SimLink; shape: PixiGraphics }> = []
      const previewShape = new Graphics()
      const leaderShape = new Graphics()
      const scaleTargets = new Map<string, number>()
      linkLayer.addChild(previewShape, leaderShape)

      const landscapePosition = () => {
        const positioned = simNodes.filter((node) => Number.isFinite(node.x) && Number.isFinite(node.y))
        const minX = Math.min(...positioned.map((node) => node.x!), 0)
        const maxX = Math.max(...positioned.map((node) => node.x!), 1)
        const minY = Math.min(...positioned.map((node) => node.y!), 0)
        const maxY = Math.max(...positioned.map((node) => node.y!), 1)
        for (const node of positioned) {
          node.fx = 34 + ((node.x! - minX) / Math.max(.0001, maxX - minX)) * (width - 68)
          node.fy = height - 34 - ((node.y! - minY) / Math.max(.0001, maxY - minY)) * (height - 68)
        }
      }
      if (mode === 'landscape') landscapePosition()
      else {
        const centre = selectedId ? byId.get(selectedId) : null
        if (centre) { centre.fx = 0; centre.fy = 0 }
      }

      for (const link of simLinks) {
        const shape = new Graphics()
        linkLayer.addChild(shape)
        linkGraphics.push({ data: link, shape })
      }

      const textStyle = new TextStyle({ fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif', fontSize: 11, fontWeight: '600', fill: pageInk, stroke: { color: pageSurface, width: 3, join: 'round' } })
      for (const node of simNodes) {
        const selected = node.id === selectedId
        const radius = node.kind === 'workspace' ? 7 : selected ? 7 : mode === 'landscape' ? node.isNoise ? 2 : 3 : 5
        const shape = new Graphics().circle(0, 0, radius).fill({ color: graphColor(node, clusterLabels), alpha: node.kind === 'workspace' ? .95 : node.isNoise ? .58 : .9 })
        if (node.kind === 'workspace') shape.circle(0, 0, radius + 1).stroke({ color: pageSurface, width: 2 })
        else if (selected) shape.circle(0, 0, radius + 2).stroke({ color: pageSurface, width: 2 })
        shape.eventMode = 'static'
        shape.cursor = 'pointer'
        shape.label = node.label
        const label = new Text({ text: compactGraphLabel(node.label), style: textStyle, resolution: Math.min((window.devicePixelRatio || 1) * 2, 4) })
        label.anchor.set(.5, 1.4)
        label.alpha = 0
        labelLayer.addChild(label)
        nodeLayer.addChild(shape)
        nodeGraphics.set(node.id, { shape, label })
        shape.on('pointerover', () => {
          hoveredId = node.id
          if (reducedMotion) shape.scale.set(1.45)
          else scaleTargets.set(node.id, 1.45)
          render()
          if (mode === 'landscape' && onPreview) {
            const request = ++previewRequest
            hoverTimer = window.setTimeout(() => {
              void onPreview(node.id).then((connections) => {
                if (hoveredId !== node.id || request !== previewRequest) return
                previewLinks = connections.flatMap((edge) => {
                  const source = byId.get(edge.source)
                  const target = byId.get(edge.target)
                  return source && target ? [{ source, target, rank: edge.rank }] : []
                })
                render()
              }).catch(() => undefined)
            }, 160)
          }
        })
        shape.on('pointerout', () => {
          hoveredId = null
          previewRequest += 1
          if (hoverTimer !== null) window.clearTimeout(hoverTimer)
          hoverTimer = null
          previewLinks = []
          if (reducedMotion) shape.scale.set(1)
          else scaleTargets.set(node.id, 1)
          render()
        })
        shape.on('pointertap', () => { if (!dragging && !movedDuringDrag) onSelect(node.id) })
      }

      const animateMagnification = () => {
        for (const [id, target] of scaleTargets) {
          const shape = nodeGraphics.get(id)?.shape
          if (!shape) { scaleTargets.delete(id); continue }
          const next = shape.scale.x + (target - shape.scale.x) * .24
          shape.scale.set(Math.abs(target - next) < .01 ? target : next)
          if (shape.scale.x === target) scaleTargets.delete(id)
        }
      }
      app.ticker.add(animateMagnification)

      const nodePosition = (node: SimNode) => mode === 'landscape'
        ? { x: node.fx ?? 0, y: node.fy ?? 0 }
        : { x: (node.x ?? 0) + width / 2, y: (node.y ?? 0) + height / 2 }

      const render = () => {
        const focus = hoveredId && (mode === 'similarity' || previewLinks.length > 0)
          ? new Set(adjacency.get(hoveredId) ?? [hoveredId])
          : null
        for (const link of previewLinks) {
          if (!focus) break
          focus.add((link.source as SimNode).id)
          focus.add((link.target as SimNode).id)
        }
        const calloutNodes = simNodes.filter((node) => node.id !== selectedId && node.id !== hoveredId && (
          mode === 'similarity' || Boolean(focus?.has(node.id))
        ))
        const calloutPlacements = new Map<string, { x: number; y: number; side: -1 | 1 }>()
        const calloutSides: Record<'left' | 'right', Array<{ node: SimNode; screenX: number; screenY: number }>> = { left: [], right: [] }
        for (const node of calloutNodes) {
          const position = nodePosition(node)
          const [screenX, screenY] = transform.apply([position.x, position.y])
          calloutSides[screenX < width / 2 ? 'right' : 'left'].push({ node, screenX, screenY })
        }
        for (const [sideName, items] of Object.entries(calloutSides) as Array<['left' | 'right', typeof calloutSides.left]>) {
          const side: -1 | 1 = sideName === 'right' ? 1 : -1
          items.sort((left, right) => left.screenY - right.screenY)
          const positions: number[] = []
          for (const [index, item] of items.entries()) positions.push(Math.max(14, item.screenY, index ? positions[index - 1] + 20 : 14))
          const overflow = Math.max(0, (positions.at(-1) ?? 0) - (height - 14))
          for (const [index, item] of items.entries()) {
            const label = nodeGraphics.get(item.node.id)!.label
            const screenLabelX = side === 1
              ? Math.min(item.screenX + 12, width - label.width - 8)
              : Math.max(item.screenX - 12, label.width + 8)
            const [x, y] = transform.invert([screenLabelX, positions[index] - overflow])
            calloutPlacements.set(item.node.id, { x, y, side })
          }
        }
        leaderShape.clear()
        for (const node of simNodes) {
          const item = nodeGraphics.get(node.id)!
          const position = nodePosition(node)
          item.shape.position.set(position.x, position.y)
          item.label.position.set(position.x, position.y)
          item.label.anchor.set(.5, 1.4)
          const active = !focus || focus.has(node.id)
          item.shape.alpha = active ? 1 : .14
          item.label.alpha = node.id === selectedId || node.id === hoveredId || calloutPlacements.has(node.id) ? 1 : 0
          item.label.scale.set(1 / Math.max(.7, transform.k))
          const callout = calloutPlacements.get(node.id)
          if (callout) {
            item.label.position.set(callout.x, callout.y)
            item.label.anchor.set(callout.side === 1 ? 0 : 1, .5)
            leaderShape.moveTo(position.x, position.y).lineTo(callout.x, callout.y).stroke({ color: '#4f7f82', width: .8 / Math.max(.7, transform.k), alpha: .48 })
          }
        }
        for (const item of linkGraphics) {
          const source = item.data.source as SimNode
          const target = item.data.target as SimNode
          const from = nodePosition(source)
          const to = nodePosition(target)
          const active = !hoveredId || source.id === hoveredId || target.id === hoveredId
          item.shape.clear().moveTo(from.x, from.y).lineTo(to.x, to.y).stroke({ color: active ? '#4f7f82' : pageLine, width: active ? 1.4 : 1, alpha: active ? .62 : .12 })
        }
        previewShape.clear()
        for (const link of previewLinks) {
          const from = nodePosition(link.source as SimNode)
          const to = nodePosition(link.target as SimNode)
          previewShape.moveTo(from.x, from.y).lineTo(to.x, to.y).stroke({ color: '#4f7f82', width: 1.25, alpha: .7 })
        }
      }

      if (mode === 'similarity') {
        simulation = forceSimulation(simNodes)
          .force('charge', forceManyBody<SimNode>().strength(-170))
          .force('center', forceCenter<SimNode>(0, 0).strength(.22))
          .force('link', forceLink<SimNode, SimLink>(simLinks).id((node) => node.id).distance((link) => 78 + Math.min(link.rank, 10) * 5).strength(.7))
          .force('collide', forceCollide<SimNode>().radius((node) => node.id === selectedId ? 28 : 20).iterations(3))
        if (reducedMotion) {
          simulation.stop()
          simulation.tick(220)
          render()
        } else {
          simulation.on('tick', render)
        }
      } else render()

      const canvasSelection = select<HTMLCanvasElement, unknown>(app.canvas)
      const zoomBehavior = zoom<HTMLCanvasElement, unknown>()
        .extent(() => [[0, 0], [width, height]] as [[number, number], [number, number]])
        .scaleExtent([.65, 2])
        .translateExtent([[-width * .4, -height * .4], [width * 1.4, height * 1.4]])
        .filter((event) => !event.ctrlKey || event.type === 'wheel')
        .on('zoom', (event) => {
          transform = event.transform
          stage.scale.set(transform.k)
          stage.position.set(transform.x, transform.y)
          const gridSize = 40 * transform.k
          host.style.backgroundSize = `${gridSize}px ${gridSize}px`
          host.style.backgroundPosition = `${transform.x}px ${transform.y}px`
          render()
        })
      canvasSelection.call(zoomBehavior)
      canvasSelection.on('dblclick.zoom', null)

      const fit = () => {
        const positions = simNodes.map(nodePosition)
        const minX = Math.min(...positions.map((point) => point.x))
        const maxX = Math.max(...positions.map((point) => point.x))
        const minY = Math.min(...positions.map((point) => point.y))
        const maxY = Math.max(...positions.map((point) => point.y))
        const graphWidth = Math.max(100, maxX - minX)
        const graphHeight = Math.max(100, maxY - minY)
        const scale = Math.min(1.35, .84 / Math.max(graphWidth / width, graphHeight / height))
        const next = zoomIdentity.translate(width / 2, height / 2).scale(scale).translate(-(minX + maxX) / 2, -(minY + maxY) / 2)
        canvasSelection.transition().duration(reducedMotion ? 0 : 240).call(zoomBehavior.transform, next)
      }
      controlsRef.current = {
        zoomBy: (factor) => canvasSelection.transition().duration(reducedMotion ? 0 : 160).call(zoomBehavior.scaleBy, factor),
        fit,
        reset: () => canvasSelection.transition().duration(reducedMotion ? 0 : 200).call(zoomBehavior.transform, zoomIdentity),
      }

      const dragBehavior = drag<HTMLCanvasElement, unknown, SimNode>()
        .container(app.canvas)
        .subject((event) => {
          const [pointerX, pointerY] = transform.invert([event.x, event.y])
          return simNodes.find((node) => {
            const position = nodePosition(node)
            return Math.hypot(pointerX - position.x, pointerY - position.y) < 14
          }) as SimNode
        })
        .on('start', (event) => {
          if (mode === 'landscape') return
          dragging = true
          movedDuringDrag = false
          if (!event.active) simulation?.alphaTarget(.45).restart()
          event.subject.fx = event.subject.x
          event.subject.fy = event.subject.y
        })
        .on('drag', (event) => {
          if (mode === 'landscape') return
          movedDuringDrag = true
          const [pointerX, pointerY] = transform.invert([event.x, event.y])
          event.subject.fx = pointerX - width / 2
          event.subject.fy = pointerY - height / 2
        })
        .on('end', (event) => {
          if (mode === 'landscape') return
          if (!event.active) simulation?.alphaTarget(0)
          if (event.subject.id !== selectedId) { event.subject.fx = null; event.subject.fy = null }
          window.setTimeout(() => { dragging = false; movedDuringDrag = false }, 0)
        })
      canvasSelection.call(dragBehavior)

      const resizeObserver = new ResizeObserver(() => {
        const nextWidth = Math.max(320, host.clientWidth)
        const nextHeight = Math.max(mode === 'similarity' ? 430 : 480, host.clientHeight)
        if (nextWidth === width && nextHeight === height) return
        width = nextWidth
        height = nextHeight
        app.renderer.resize(width, height)
        if (mode === 'landscape') landscapePosition()
        render()
      })
      resizeObserver.observe(host)
      cleanup = () => {
        controlsRef.current = null
        if (hoverTimer !== null) window.clearTimeout(hoverTimer)
        host.style.removeProperty('background-size')
        host.style.removeProperty('background-position')
        resizeObserver.disconnect()
        app.ticker.remove(animateMagnification)
        simulation?.stop()
        canvasSelection.on('.zoom', null).on('.drag', null)
        app.destroy(true)
      }
    }

    void setup()
    return () => { disposed = true; cleanup() }
  }, [edges, mode, nodes, onPreview, onSelect, selectedId, themeVersion])

  return <div className="cohort-graph-shell">
    <div className="cohort-graph-controls" aria-label="Graph view controls">
      <button type="button" onClick={() => controlsRef.current?.zoomBy(1.2)} aria-label="Zoom in"><ZoomIn size={16} aria-hidden="true" /></button>
      <button type="button" onClick={() => controlsRef.current?.zoomBy(.83)} aria-label="Zoom out"><ZoomOut size={16} aria-hidden="true" /></button>
      <button type="button" onClick={() => controlsRef.current?.fit()} aria-label="Fit graph"><RotateCcw size={16} aria-hidden="true" /></button>
      <button type="button" onClick={onToggleExpanded} aria-label={expanded ? 'Exit expanded graph' : 'Expand graph'} aria-pressed={expanded}>{expanded ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}</button>
    </div>
    {nodes.length ? <div ref={hostRef} className="cohort-graph-host" /> : <div className="cohort-graph-empty"><strong>No records are available</strong><span>Try another perspective or group filter.</span></div>}
  </div>
}
