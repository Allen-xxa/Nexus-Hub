import React, { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { dropTiles, global as onCanvas, local as onScreen, projectPanels, projectTiles, retainDesktopPositions, savedPanelPosition, screenAt, screenForRect, screenPreview, wallpaperRects, workAreas } from './work-areas.js';
import { combinePanels, defaultLayout, defaultPanelSize, detachPanelPosition, fits, freePosition, groupItems, guidedGroupPlacement, guidedPlacement, insertManualItems, isWidget, LIMIT, loadLayout, magneticPlacement, manualItems, newPanelPlacement, outsideStack, panelFrames, panelRect, placement, relocateLayout, removePanel, reorderTabs, rewriteFilePaths, splitPanel, storeLayout, upgradeControlPanel } from './layout.js';
import { useDesktopTrace } from './desktop-trace.js';
import { fileInsertion } from './file-insertion.js';
import { desktopTooltip, filePathHint, startDesktopTooltips } from './file-path-tooltip.js';
import { followMappedFolder, mappedTrail } from './mapped-navigation.js';
import { nativeGroupPreview, previewBounds } from './group-preview.js';
import { boxSelection, clickSelection, intersectsSelection } from './selection.js';
import ClockFace, { useClockWeather } from './clock.jsx';
import { clockKey, readClockSettings } from './clock-weather.js';
import { ControlConfirmation, ControlPanel, exitApp } from './control-panel.jsx';
import { PomodoroFace, usePomodoro } from './pomodoro.jsx';
import { initialTimer } from './pomodoro-timer.js';
import { NotesCard } from './notes.jsx';
import { TodoCard, useTodos } from './todo.jsx';
import { storage } from './storage.js';
import { useWorkbenchPreferences } from './preferences.js';
import './style.css';

const CalendarCard = lazy(() => import('./calendar.jsx').then((module) => ({ default: module.CalendarCard })));
const componentLabels = { box: '盒子', clock: '时钟', pomodoro: '番茄时钟', calendar: '日历', control: '控制面板', notes: '便笺', todo: '待办' };
const sampleFiles = ['项目资料', '会议记录.txt', '参考文档.pdf'];
const sampleTodos = { todos: ['整理项目资料', '准备会议提纲', '归档本周记录'].map((title, index) => ({ id: `sample-${index}`, title, done: false, due: null, children: [] })) };

const icons = {
  file: 'M6 3h8l4 4v14H6zM14 3v5h4',
  folder: 'M3 6h7l2 2h9v12H3z',
  up: 'M12 20V4m-6 6 6-6 6 6',
  shortcut: 'M6 11V3h8l4 4v14H6v-3M14 3v5h4M3 16h9m-3-3 3 3-3 3',
  view: 'M4 5h16v14H4zM4 10h16m-10 0v9',
  chevron: 'm9 6 6 6-6 6',
  actions: 'M5 9h14M5 15h10',
  box: 'M3 5h18v14H3zM3 9h18M7 13h3m4 0h3M7 16h3m4 0h3',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 4v5l3 2',
  pomodoro: 'M9 3h6m-3 0v4m5 2 2-2m0 7a7 7 0 1 1-14 0 7 7 0 0 1 14 0zm-7-4v4l2 2',
  play: 'm9 5 12 7-12 7z',
  pause: 'M9 6v12m6-12v12',
  reset: 'M4 11a8 8 0 1 1 2 6m-2-6V5m0 6h6',
  control: 'M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-6 0v6',
  power: 'M12 3v9M7 6a8 8 0 1 0 10 0',
  displayOff: 'M3 7h3m3-2h12v11h-2M3 7v9h12M8 20h8m-4-4v4M3 3l18 18',
  lock: 'M6 10V7a6 6 0 0 1 12 0v3m-13 0h14v11H5z',
  exit: 'M11 4H4v16h7m-2-8h12m-4-4 4 4-4 4',
  volume: 'M3 9h4l5-4v14l-5-4H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
  muted: 'M3 9h4l5-4v14l-5-4H3zm13 0 5 6m0-6-5 6',
  settings: 'M4 7h16M4 12h16M4 17h16M8 5v4m8 1v4m-5 1v4',
  close: 'm6 6 12 12M18 6 6 18',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 14h10l1-14M10 10v6m4-6v6',
  notes: 'M5 3h14v12l-6 6H5zM13 21v-6h6M8 7h8M8 11h8',
  todo: 'M6 7h1m4 0h7M6 12h1m4 0h7M6 17h1m4 0h7',
  calendar: 'M7 3v3m10-3v3M4 9h16M5 5h14v15H5z',
  gear: 'M9 3h6l.7 2.5 2 .9 2.3-.8 2 3.5-1.8 1.9v2l1.8 1.9-2 3.5-2.3-.8-2 .9L15 21H9l-.7-2.5-2-.9-2.3.8-2-3.5L3.8 13v-2L2 9.1l2-3.5 2.3.8 2-.9zM15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0z',
  notesList: 'M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1',
  noteOrdered: 'M10 6h11M10 12h11M10 18h11M4 4h1v5M3 9h4M3 14h4l-4 4h4',
  pin: 'M8 4h8l-1 6 4 4v2H5v-2l4-4zm4 12v5',
  add: 'M12 5v14M5 12h14',
  resize: 'M9 19 19 9M14 19l5-5',
};
const Icon = ({ name }) => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path strokeLinecap={name === 'actions' ? 'round' : undefined} d={icons[name]} /></svg>;
function MappedBreadcrumb({ trail, onNavigate }) {
  const parts = useRef(null);
  const current = trail.at(-1);
  useLayoutEffect(() => { parts.current.scrollLeft = parts.current.scrollWidth; }, [current]);
  return <nav className="mapped-breadcrumb" aria-label="目录导航">
    <button type="button" className="icon-control panel-ghost" aria-label="返回上一级" {...desktopTooltip('返回上一级')} onClick={(event) => onNavigate(trail.at(-2), event.currentTarget)}><Icon name="up" /></button>
    <ol ref={parts} onWheel={(event) => { if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}>
      {trail.map((path, i) => <li key={path}>
        {i > 0 && <Icon name="chevron" />}
        <button type="button" className="panel-ghost" {...desktopTooltip(path)} aria-current={path === current ? 'location' : undefined} onClick={(event) => onNavigate(path, event.currentTarget)}>{fileName(path.replace(/[\\/]+$/, ''))}</button>
      </li>)}
    </ol>
  </nav>;
}

const fileName = (path) => path.split(/[\\/]/).at(-1) || path;
const viewMenuItems = [['details', '详细信息', '选择显示列'], ['list', '列表', '选择列数'], ['icons', '图标', '选择图标大小'], ['sort', '排序', '排序设置']];
const detailColumns = [['name', '名称', 'minmax(0, 1fr)'], ['type', '类型', 'minmax(0, 72px)'], ['size', '大小', '57px'], ['modified', '修改时间', '108px']];
const sortChoices = [...detailColumns, ['manual', '手动排序']];
const listChoices = Array.from({ length: 7 }, (_, n) => [n, n ? `${n} 列` : '自动']);
const iconChoices = [[48, '小'], [64, '中'], [80, '大']];
const previousIconSizes = { 40: 48, 56: 64, 72: 80 };
const detailCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const displayDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23' });
const displaySize = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const sizeUnits = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
function formatSize(size) {
  if (size == null) return '—';
  let unit = 0;
  while (size >= 1024 && unit < sizeUnits.length - 1) { size /= 1024; unit++; }
  return `${displaySize.format(size)} ${sizeUnits[unit]}`;
}
function itemKind(name, item) {
  if (item?.directory) return ['folder', '文件夹'];
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot + 1).toUpperCase() : '';
  if (extension === 'LNK' || extension === 'URL') return ['shortcut', '快捷方式'];
  return ['file', extension ? `${extension} 文件` : '文件'];
}
function sortItems(items, metadata, { field, descending }) {
  const values = new Map(items.map((path) => {
    const item = metadata.get(path);
    const value = field === 'name' ? fileName(path) : field === 'type' ? itemKind(fileName(path), item)[1] : item?.[field];
    return [path, value];
  }));
  items.sort((a, b) => {
    const left = values.get(a), right = values.get(b);
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    const order = typeof left === 'number' ? left - right : detailCollator.compare(left, right);
    return descending ? -order : order;
  });
}
const viewport = () => ({ width: window.innerWidth, height: window.innerHeight, scale: window.devicePixelRatio });
const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const resizeHandles = [['nw', '左上角'], ['n', '上边'], ['ne', '右上角'], ['e', '右边'], ['se', '右下角'], ['s', '下边'], ['sw', '左下角'], ['w', '左边']];
const detailsMinWidth = 444;
const emptySelection = { paths: new Set(), anchor: null };
const frameKey = (panel) => panel.frameId ?? panel.id;
function FileIcon({ path, kind, scale, iconSize }) {
  const ref = useRef();
  const [src, setSrc] = useState(null);
  const size = Math.min(240, Math.ceil(iconSize * Math.max(1, scale)));
  useEffect(() => {
    setSrc(null);
    let stopped = false;
    let retryTimer;
    let url;
    const load = (attempt = 0) => {
      invoke('read_file_icon', { path, size }).then((bytes) => {
        if (stopped) return;
        url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
        setSrc(url);
      }).catch(() => {
        // A transient icon lookup must not leave the placeholder until the whole view reloads.
        if (!stopped && attempt < 3) retryTimer = setTimeout(() => load(attempt + 1), 150 * 3 ** attempt);
      });
    };
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      load();
    });
    observer.observe(ref.current);
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      observer.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, size]);
  return <span className="item-image" ref={ref}>{src ? <img alt="" src={src} draggable={false} /> : <Icon name={kind} />}</span>;
}

function ViewMenu({ panel, view, columns, iconSize, listColumns, sort, items, openMenus, onToggle, save }) {
  const id = `panel-view-${panel.id}`;
  const canShowDetails = panel.width >= detailsMinWidth;
  return <>
    <button type="button" className="icon-control panel-ghost" popoverTarget={id} aria-label={`${panel.name}：查看方式`} {...desktopTooltip('查看方式')}><Icon name="view" /></button>
    <div className="panel-actions panel-view-menu" id={id} popover="auto" role="group" aria-label={`${panel.name}的查看方式`} onToggle={onToggle}>
      {viewMenuItems.map(([mode, label, optionsLabel]) => {
        const submenuId = `${id}-${mode}`;
        const sorting = mode === 'sort';
        const disabled = mode === 'details' && !canShowDetails;
        const choices = mode === 'list' ? listChoices : iconChoices;
        const value = mode === 'list' ? listColumns : iconSize;
        const open = (source) => {
          const submenu = source.nextElementSibling;
          if (!submenu.matches(':popover-open')) submenu.showPopover({ source });
          return submenu;
        };
        return <React.Fragment key={mode}>
          {sorting && <hr className="panel-menu-divider" />}
          <div className="panel-view-row" onPointerEnter={(event) => {
            if (event.pointerType !== 'touch') open(event.currentTarget.firstElementChild);
          }}>
            <button type="button" className="panel-view-choice" aria-pressed={sorting ? undefined : view === mode} aria-disabled={disabled || undefined} aria-controls={submenuId} aria-expanded={openMenus.some((menu) => menu.id === submenuId)} {...desktopTooltip(disabled ? `容器至少需要 ${detailsMinWidth} px 宽` : undefined)} onClick={(event) => {
              if (!sorting && !disabled && view !== mode) save({ view: mode });
              open(event.currentTarget);
            }} onKeyDown={(event) => {
              if (event.key !== 'ArrowRight') return;
              event.preventDefault();
              const submenu = open(event.currentTarget);
              (submenu.querySelector('input:checked:not(:disabled)') ?? submenu.querySelector('input:not(:disabled)'))?.focus();
            }}><span aria-hidden="true">{view === mode ? '✓' : ''}</span>{label}<Icon name="chevron" /></button>
            <div className="panel-actions panel-view-submenu" id={submenuId} popover="auto" role="group" aria-label={optionsLabel} onToggle={onToggle}>
              {sorting ? <>
                <div role="radiogroup" aria-label="排序依据">
                  {sortChoices.map(([field, name]) => <label key={field}><input type="radio" name={`${submenuId}-field`} checked={sort.field === field} onChange={() => save({
                    sort: { ...sort, field },
                    ...(field === 'manual' && !Array.isArray(panel.manualOrder) ? { manualOrder: items } : {}),
                  })} />{name}</label>)}
                </div>
                <hr className="panel-menu-divider" />
                <div role="radiogroup" aria-label="排序方向">
                  {[[false, '升序'], [true, '降序']].map(([descending, name]) => <label key={name}><input type="radio" name={`${submenuId}-direction`} disabled={sort.field === 'manual'} checked={sort.field !== 'manual' && sort.descending === descending} onChange={() => save({ sort: { ...sort, descending } })} />{name}</label>)}
                </div>
              </> : mode === 'details' ? detailColumns.map(([field, name]) => {
                const checked = columns.some(([key]) => key === field);
                return <label key={field}><input type="checkbox" checked={checked} disabled={field === 'name'} onChange={(event) => {
                  const fields = columns.map(([key]) => key);
                  save({ ...(canShowDetails ? { view: mode } : {}), detailColumns: event.target.checked ? [...fields, field] : fields.filter((key) => key !== field) });
                }} />{name}</label>;
              }) : choices.map(([option, name]) => <label key={option}><input type="radio" name={submenuId} checked={value === option} onClick={() => {
                if (value === option && view !== mode) save({ view: mode });
              }} onChange={() => {
                save({ view: mode, ...(mode === 'list' ? { listColumns: option } : { iconSize: option }) });
              }} />{name}</label>)}
            </div>
          </div>
        </React.Fragment>;
      })}
    </div>
  </>;
}

const reportStartup = (stage, detail) => invoke('startup_stage', { stage, detail }).catch(() => {});
const layoutDraftKey = 'nexus:layout-draft';

function recoverLayoutDraft(panels) {
  try {
    const saved = JSON.parse(localStorage.getItem(layoutDraftKey));
    if (saved?.base === JSON.stringify(panels) && Array.isArray(saved.draft)) return saved.draft;
  } catch { /* Draft recovery is optional; the committed layout is authoritative. */ }
  return null;
}

function Workbench({ saved }) {
  useEffect(() => { reportStartup('loaded'); }, []);
  useEffect(() => { if (saved.error) reportStartup('storage_failed'); }, [saved.error]);
  const [layout, setLayout] = useState(saved.layout);
  const { appearance, doubleClick, mappedInPlace } = useWorkbenchPreferences();
  const [contentsHidden, setContentsHidden] = useState(false);
  useEffect(() => { if (!doubleClick) setContentsHidden(false); }, [doubleClick]);
  const latestLayout = useRef(layout);
  const savingLayout = useRef(false);
  const [todoPickerRect, setTodoPickerRect] = useState(null);
  const todoStore = useTodos();
  const [resettingTakeover, setResettingTakeover] = useState(false);
  const [clockSettings, setClockSettings] = useState(() => readClockSettings(storage.getItem(clockKey)));
  const clockWeather = useClockWeather(clockSettings, layout.panels.some((panel) => panel.kind === 'clock'));
  const [controlBusy, setControlBusy] = useState(false);
  const controlRunning = useRef(false);
  const [controlNotice, setControlNotice] = useState('');
  useEffect(() => {
    if (!controlNotice) return;
    const timer = setTimeout(() => setControlNotice(''), 3500);
    return () => clearTimeout(timer);
  }, [controlNotice]);
  const modalOpen = controlBusy;
  const [fileRename, setFileRename] = useState(null);
  const renameInput = useRef();
  const [fileBusy, setFileBusy] = useState(false);
  const workbenchElement = useRef();
  const handleFileKeyboard = useRef();
  const refreshDesktop = useRef();
  const [draft, setDraft] = useState(() => saved.error ? null : recoverLayoutDraft(saved.layout.panels));
  useLayoutEffect(() => {
    if (draft === null) return;
    try { localStorage.setItem(layoutDraftKey, JSON.stringify({ base: JSON.stringify(layout.panels), draft })); }
    catch { /* Live drafts remain available until the window closes. */ }
  }, [draft, layout.panels]);
  const [layoutSelection, setLayoutSelection] = useState(emptySelection.paths);
  const [layoutError, setLayoutError] = useState('');
  const [previewScale, setPreviewScale] = useState(1);
  const [wallpaper, setWallpaper] = useState(null);
  const editorSpace = useRef();
  const editorStage = useRef();
  const addWidgetButtons = useRef({});
  const [pomodoro, actOnPomodoro] = usePomodoro();
  const editingLayout = draft !== null;
  const hideDesktopContents = doubleClick && contentsHidden && !editingLayout;
  const sourcePanels = draft ?? layout.panels;
  const boxStacks = layout.boxStacks;
  const panelsById = useMemo(() => new Map(sourcePanels.map((panel) => [panel.id, panel])), [sourcePanels]);
  const frames = useMemo(() => panelFrames(sourcePanels, boxStacks), [sourcePanels, boxStacks]);
  const hasWidget = (kind) => kind !== 'notes' && sourcePanels.some((panel) => panel.kind === kind);
  const [pinnedNotes, setPinnedNotes] = useState(new Set());
  useEffect(() => {
    const unlisten = listen('note-window-closed', ({ payload }) => setPinnedNotes((current) => new Set([...current].filter((id) => id !== payload))));
    // Reconcile when the frontend reloads while a native card is still open.
    invoke('pinned_note_cards').then((ids) => setPinnedNotes(new Set(ids))).catch(() => {});
    return () => { unlisten.then((stop) => stop()).catch(() => {}); };
  }, []);
  const [bounds, setBounds] = useState(viewport);
  const [screenData, setScreenData] = useState(null);
  const [hostReady, setHostReady] = useState(false);
  const screens = useMemo(() => workAreas(screenData, bounds), [screenData, bounds]);
  const primary = screens[0];
  const home = layout.homeScreen ?? primary.id;
  const [editorScreen, setEditorScreen] = useState();
  const editorArea = screens.find((s) => s.id === editorScreen) ?? primary;
  const [previewScreenId, setPreviewScreenId] = useState();
  const previewArea = screens.find((s) => s.id === previewScreenId) ?? editorArea;
  const { frame: previewFrame, reserved: taskbarInsets } = screenPreview(previewArea, screenData?.find((s) => s.id === previewArea.id)?.monitor, bounds.scale);
  const hasTaskbar = taskbarInsets.some(Boolean);
  const areaAt = (x, y) => screenAt(screens, x, y);
  const placementAreaAt = (x, y) => editingLayout ? screenAt([previewArea], x, y) : areaAt(x, y);
  const areaFor = (rect) => screenForRect(screens, rect);
  const fitsArea = (rect, others, area = areaFor(rect)) => !!area && fits(onScreen(rect, area), others.map((p) => onScreen(p, area)), area);
  const placePanel = (point, kind, context) => {
    const areas = point ? [placementAreaAt(...point)].filter(Boolean) : editingLayout ? [previewArea] : screens;
    for (const area of areas) {
      const peers = panels.filter((p) => areaFor(p) === area).map((p) => onScreen(p, area));
      const position = newPanelPlacement(peers, area, point && [point[0] - area.x, point[1] - area.y], kind, context);
      if (position && fits(position, peers, area)) return onCanvas(position, area);
    }
    return null;
  };
  const detachPosition = (panel, point) => {
    const area = point ? areaAt(...point) : areaFor(panel);
    if (!area) return null;
    const position = detachPanelPosition(onScreen(panel, area), panels.filter((p) => areaFor(p) === area).map((p) => onScreen(p, area)), area,
      point && [point[0] - area.x, point[1] - area.y]);
    return position && onCanvas(position, area);
  };
  const [desktopData, setDesktop] = useState({ items: [], positions: [], spacing: [75, 100] });
  const desktop = desktopData.items;
  const [linked, setLinked] = useState([]);
  const [mapped, setMapped] = useState(new Map());
  const mappedTrails = useMemo(() => new Map(layout.panels.filter((panel) => panel.kind === 'mapped')
    .map((panel) => [panel.id, mappedTrail(panel)])), [layout.panels]);
  const mappedFolder = (panel) => mappedTrails.get(panel?.id)?.at(-1);
  const mappedFolders = JSON.stringify([...new Set([...mappedTrails.values()].map((trail) => trail.at(-1)))]);
  const [mappedRefresh, setMappedRefresh] = useState(0);
  const [active, setActive] = useState(false);
  const [ready, setReady] = useState(false);
  const [shapeReady, setShapeReady] = useState(null);
  const [shapeError, setShapeError] = useState('');
  const [scanError, setScanError] = useState('');
  const [error, setError] = useState('');
  const [editingTitle, setEditingTitle] = useState(null);
  const [openMenus, setOpenMenus] = useState([]);
  const [selection, setSelection] = useState(emptySelection);
  const [marquee, setMarquee] = useState(null);
  const desktopMarquee = useRef();
  const onDesktopPointer = useRef();
  const [moving, setMoving] = useState(null);
  const [over, setOver] = useState(null);
  const [dragged, setDragged] = useState(null);
  const [fileGhostPosition, setFileGhostPosition] = useState(null);
  const gesture = useRef();
  const finishLatest = useRef();
  const fileGhost = useRef();
  const fileMarker = useRef();
  const skipClick = useRef(false);
  const onNativeDrop = useRef();
  const onNativeDragPosition = useRef();
  const onDesktopCreate = useRef();
  const addMappedPanel = useRef();
  const pickingFolder = useRef(false);
  const transferring = useRef(false);
  const onDesktopEdit = useRef();
  const takeoverStarted = useRef(false);
  const [takeoverSettled, setTakeoverSettled] = useState(false);
  const [desktopMenuReady, setDesktopMenuReady] = useState(false);
  const winrust = !!desktopData.winrust;
  // Prepare WinRust's layout behind the empty native mask without activating its controls.
  const showDesktop = active || winrust;
  const panels = useMemo(() => projectPanels(frames, screens, home).filter((panel) => showDesktop || panel.kind === 'control').map((frame) => {
    if (!boxStacks || !Object.hasOwn(boxStacks, frame.id)) return frame;
    const { x, y, width, height } = frame;
    return { ...panelsById.get(boxStacks[frame.id].active), x, y, width, height, frameId: frame.id };
  }), [showDesktop, frames, boxStacks, panelsById, screens, home]);
  const previewPanels = editingLayout ? panels.filter((panel) => areaFor(panel) === previewArea) : panels;
  const selectedPanels = editingLayout ? previewPanels.filter((panel) => layoutSelection.has(frameKey(panel))) : [];
  const selectedPanel = selectedPanels.length === 1 ? selectedPanels[0] : null;
  const layoutGroup = (panel) => editingLayout && layoutSelection.has(frameKey(panel)) ? selectedPanels : [panel];
  const looseMetadata = useMemo(() => new Map([...linked, ...desktop].map((item) => [item.path, item])), [linked, desktop]);
  const metadata = useMemo(() => new Map([...looseMetadata, ...[...mapped.values()].flatMap(({ items }) => items.map((item) => [item.path, item]))]), [looseMetadata, mapped]);
  const at = (x, y) => panels.find((panel) => {
    const { left, top, width, height } = panelRect(panel);
    return x >= left && x < left + width && y >= top && y < top + height;
  });
  const desktopNames = useMemo(() => new Map(desktopData.positions.map(([path, , , label]) => [path.toLowerCase(), label])), [desktopData.positions]);
  const desktopIconSize = Math.min(240, Math.max(16, Math.round((desktopData.icon_size || 48) / bounds.scale)));
  const spacing = useMemo(() => desktopData.spacing.map((size, axis) => desktopData.winrust
    ? Math.round(size / bounds.scale) : Math.max(axis ? 72 : 52, Math.round(size / bounds.scale))), [desktopData.spacing, desktopData.winrust, bounds.scale]);
  const placementKey = desktopData.winrust ? 'winrustDesktopPlacement' : 'desktopPlacement';
  const overrides = layout[placementKey]?.sortKey === desktopData.sort_key ? layout[placementKey]?.positions : undefined;
  const { byGroup, tiles, overflow } = useMemo(() => {
    const visibleBoxes = panels.flatMap((panel) => panel.frameId ? boxStacks[panel.frameId].tabs.map((id) => panelsById.get(id)) : [panel]);
    const byGroup = new Map(visibleBoxes.filter((panel) => !isWidget(panel.kind) && panel.kind !== 'mapped').map(({ id }) => [id, []]));
    const loose = [];
    for (const path of showDesktop ? looseMetadata.keys() : []) {
      const group = byGroup.get(layout.groups[path]);
      (group ?? loose).push(path);
    }
    for (const panel of visibleBoxes) {
      if (panel.kind === 'mapped') byGroup.set(panel.id, mapped.get(mappedFolder(panel))?.items.map(({ path }) => path) ?? []);
    }
    if (editingLayout) return { byGroup, tiles: [], overflow: 0 };
    const ranks = new Map([...desktopNames.keys()].map((path, index) => [path, index]));
    loose.sort((a, b) => (ranks.get(a.toLowerCase()) ?? ranks.size) - (ranks.get(b.toLowerCase()) ?? ranks.size)
      || detailCollator.compare(fileName(a), fileName(b)));
    return { byGroup, ...projectTiles(loose, spacing, panels, screens, { automatic: desktopData.automatic, overrides, home }) };
  }, [showDesktop, panels, boxStacks, panelsById, layout.groups, looseMetadata, mapped, mappedTrails, desktopData.automatic, desktopNames, spacing, overrides, screens, home, editingLayout]);
  const status = saved.error || shapeError || error || scanError || controlNotice
    || (overflow ? `桌面空间不足，${overflow} 个项目暂未显示。` : '')
    || (active && panels.length !== frames.length ? '部分组件超出当前桌面容量，布局仍已保留。' : '');
  const statusRect = onCanvas({ x: 8, y: Math.max(0, primary.height - 44), width: Math.min(360, primary.width - 8), height: 36 }, primary);
  const desktopOrder = useMemo(() => [...tiles].sort((a, b) => a.x - b.x || a.y - b.y).map(({ path }) => path), [tiles]);
  // Explorer still uses a full hit surface during gestures; WinRust exposes only what it paints.
  const regions = editingLayout ? [[editorArea.x, editorArea.y, editorArea.x + editorArea.width, editorArea.y + editorArea.height]]
    : !winrust && (moving || dragged || marquee?.desktop) ? screens.map(({ x, y, width, height }) => [x, y, x + width, y + height])
      : [...panels.filter((panel) => !pinnedNotes.has(panel.id) && (!winrust || panel.id !== moving?.members?.[0]?.id)), ...tiles, ...(status ? [statusRect] : [])].map((panel) => {
    const { left, top, width, height } = panelRect(panel);
    return [left, top, left + width, top + height];
  });
  // Keep the wallpaper visible inside and outside the marquee, even if newly exposed pixels flatten to black.
  if (winrust && marquee?.desktop && marquee.width > 0 && marquee.height > 0) {
    const { left, top, width, height } = marquee;
    const right = left + width;
    const bottom = top + height;
    const edge = Math.min(1, width, height);
    regions.push([left, top, right, top + edge], [left, bottom - edge, right, bottom],
      [left, top, left + edge, bottom], [right - edge, top, right, bottom]);
  }
  const rectangles = JSON.stringify(regions.map((rect) => rect.map((n) => Math.round(n * bounds.scale))));

  useLayoutEffect(() => {
    for (const tab of workbenchElement.current.querySelectorAll('.box-tab[aria-selected="true"]')) {
      tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [active, boxStacks, editingLayout, bounds.width, layout.panels]);

  useLayoutEffect(() => {
    if (!fileRename) return;
    const { row, label, track, centered, scroll } = fileRename;
    const input = renameInput.current;
    const align = () => {
      if (!row.isConnected) { setFileRename(null); return; }
      const text = label.getBoundingClientRect();
      const area = track.getBoundingClientRect();
      const clip = scroll?.getBoundingClientRect();
      const heading = scroll?.querySelector('.detail-heading')?.getBoundingClientRect();
      const minTop = Math.max(heading?.bottom ?? clip?.top ?? 0, 0);
      const bottom = Math.min(clip?.bottom ?? row.getBoundingClientRect().bottom, window.innerHeight);
      const height = Math.min(Math.max(20, text.height), bottom - minTop);
      if (text.bottom <= minTop || text.top >= bottom || height <= 0) {
        setFileRename(null);
        return;
      }
      const top = Math.min(bottom - height, Math.max(minTop, text.top));
      const left = Math.max(0, centered ? area.left + 2 : text.left);
      Object.assign(input.style, { left: `${left}px`, top: `${top}px`, height: `${height}px`,
        width: `${Math.max(0, Math.min(window.innerWidth, area.right - 2) - left)}px` });
    };
    align();
    scroll?.addEventListener('scroll', align);
    return () => scroll?.removeEventListener('scroll', align);
  });

  useLayoutEffect(() => {
    if (!fileRename) return;
    renameInput.current.focus({ preventScroll: true });
    renameInput.current.setSelectionRange(0, fileRename.selectedLength);
  }, [fileRename]);

  useLayoutEffect(() => {
    const resize = () => setBounds(viewport());
    const cancelDrag = () => finishLatest.current(null, true);
    const keydown = (event) => handleFileKeyboard.current(event);
    window.addEventListener('resize', resize);
    window.addEventListener('blur', cancelDrag);
    window.addEventListener('keydown', keydown);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('blur', cancelDrag);
      window.removeEventListener('keydown', keydown);
    };
  }, []);

  useLayoutEffect(() => {
    if (!editingLayout) return;
    const space = editorSpace.current;
    const fitPreview = () => {
      const scale = Math.min(1, space.clientWidth / previewFrame.width, space.clientHeight / previewFrame.height);
      if (scale > 0) setPreviewScale(scale);
    };
    fitPreview();
    const observer = new ResizeObserver(fitPreview);
    observer.observe(space);
    return () => observer.disconnect();
  }, [editingLayout, previewFrame.width, previewFrame.height]);

  useEffect(() => {
    if (!editingLayout) { setWallpaper(null); return; }
    let closed = false;
    invoke('desktop_background').then((background) => {
      if (!closed) setWallpaper(background);
    }).catch(() => {}); // A missing wallpaper does not prevent editing the layout.
    return () => { closed = true; };
  }, [editingLayout]);

  useEffect(() => {
    let stopped = false, previous, timer;
    async function refresh() {
      try {
        const next = await invoke('desktop_screens');
        if (stopped) return;
        setHostReady(Boolean(next?.length));
        if (!next?.length) {
          takeoverStarted.current = false;
          return;
        }
        const key = JSON.stringify(next);
        if (key !== previous) {
          previous = key;
          finishLatest.current(null, true);
          desktopMarquee.current = null;
          setMarquee(null);
          setBounds(viewport());
          setScreenData(next);
        }
      } catch (message) {
        if (!stopped) {
          setHostReady(false);
          takeoverStarted.current = false;
          setError(`无法同步显示器：${message}`);
        }
      } finally {
        if (!stopped) timer = setTimeout(refresh, 850);
      }
    }
    refresh();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);

  const preparingSurface = !hostReady || !screenData || (!ready && !scanError);
  // Revealing the WinRust surface before its native icons are hidden can break transparency.
  const waitingForTakeover = winrust && !takeoverSettled && !scanError && !saved.error && (desktopMenuReady || !error);
  const surfaceHidden = preparingSurface || hideDesktopContents || waitingForTakeover || resettingTakeover;
  useDesktopTrace(resettingTakeover ? 'resetting_takeover' : preparingSurface ? 'preparing'
    : waitingForTakeover ? 'waiting_for_takeover' : hideDesktopContents ? 'hidden_by_user' : 'visible', screenData, editingLayout, Boolean(wallpaper?.image));
  const surfaceRectangles = surfaceHidden ? '[]' : rectangles;
  useLayoutEffect(() => {
    let outdated = false;
    const regions = JSON.parse(surfaceRectangles);
    const surface = workbenchElement.current;
    const overlays = surfaceHidden ? [] : [
      ...openMenus.filter((menu) => menu.matches(':popover-open')),
      ...surface.querySelectorAll('.todo-picker'),
      ...(winrust && !editingLayout ? surface.querySelectorAll([
        '.container-panel[data-dragging="true"]', '.placement-preview',
        '.file-insert-marker:not([hidden])',
        '.file-drag-ghost:not([hidden]):not(.group-drag-ghost)', '.file-drag-ghost:not([hidden]) .group-drag-part',
      ].join(',')) : []),
    ];
    const addRegion = (left, top, right, bottom) => {
      const clipped = [Math.max(0, left), Math.max(0, top), Math.min(bounds.width, right), Math.min(bounds.height, bottom)]
        .map((n) => Math.round(n * bounds.scale));
      if (clipped[0] < clipped[2] && clipped[1] < clipped[3]) regions.push(clipped);
    };
    for (const popup of overlays) {
      const { left, top, right, bottom } = popup.getBoundingClientRect();
      if (popup.matches('.placement-preview')) {
        const edge = Math.min(1, right - left, bottom - top);
        addRegion(left, top, right, top + edge);
        addRegion(left, bottom - edge, right, bottom);
        addRegion(left, top, left + edge, bottom);
        addRegion(right - edge, top, right, bottom);
      } else addRegion(left, top, right, bottom);
    }
    invoke('set_panel_regions', { panels: regions }).then(() => {
      if (!outdated) { setShapeReady(surfaceRectangles); setShapeError(''); }
    }, (message) => {
      if (!outdated) { setShapeReady(null); setShapeError(String(message)); }
    });
    return () => { outdated = true; };
  }, [surfaceRectangles, surfaceHidden, openMenus, todoPickerRect, bounds, screenData, winrust, editingLayout, moving, fileGhostPosition]);

  useEffect(() => {
    let stopped = false;
    let timer;
    let scanning = false;
    let changed = false;
    let scanFailureLogged = false;
    let rebuilding = false;
    async function scan() {
      scanning = true;
      changed = false;
      try {
        const data = await invoke('desktop_items');
        if (!stopped) { setDesktop(data); setReady(true); setScanError(''); }
      } catch (message) {
        if (!stopped) {
          const detail = String(message);
          setScanError(detail);
          if (!scanFailureLogged) reportStartup('desktop_scan_failed', detail);
          scanFailureLogged = true;
        }
      } finally {
        scanning = false;
        if (!stopped) timer = setTimeout(scan, changed ? 60 : 2000);
      }
    }
    scan();
    const queueScan = () => {
      if (stopped || changed) return;
      changed = true;
      if (!scanning) {
        clearTimeout(timer);
        timer = setTimeout(scan, 60);
      }
    };
    refreshDesktop.current = queueScan;
    const desktopChanges = listen('desktop-items-changed', queueScan);
    desktopChanges.catch(() => {}); // Periodic scanning still works without notifications.
    const listener = getCurrentWebview().onDragDropEvent(({ payload }) => onNativeDrop.current(payload));
    listener.catch(() => { if (!stopped) setError('无法监听资源管理器拖放。'); });
    const dragPosition = listen('file-drag-position', ({ payload }) => onNativeDragPosition.current(payload));
    dragPosition.catch(() => { if (!stopped) setError('无法监听文件拖动位置。'); });
    const desktopClick = listen('desktop-blank-pointer', ({ payload }) => {
      if (!stopped) onDesktopPointer.current(payload);
    });
    desktopClick.catch(() => { if (!stopped) setError('无法监听桌面空白点击。'); });
    const hostChange = listen('desktop-host-changing', async () => {
      if (stopped || rebuilding) return;
      rebuilding = true;
      try {
        if (!await storage.flush()) throw '有修改尚未保存，工作台未切换。';
        if (!stopped) await invoke('rebuild_desktop_window');
      } catch (message) {
        if (!stopped) setError(`无法切换桌面宿主：${message}`);
      } finally { rebuilding = false; }
    });
    hostChange.catch(() => { if (!stopped) setError('无法监听桌面宿主切换。'); });
    const menuListeners = [
      listen('desktop-create-panel', ({ payload }) => { if (!stopped) onDesktopCreate.current(undefined, payload); }),
      listen('desktop-create-mapped-panel', ({ payload }) => { if (!stopped) onDesktopCreate.current('mapped', payload); }),
      listen('desktop-edit-layout', ({ payload }) => { if (!stopped) onDesktopEdit.current(payload); }),
      listen('desktop-open-settings', () => { if (!stopped) openSettings(); }),
      listen('desktop-exit-workbench', () => { if (!stopped) runControl(exitApp); }),
      listen('portable-update-exit', () => { if (!stopped) runControl(exitApp, true); }),
    ];
    Promise.all(menuListeners).then(() => {
      if (!stopped) setDesktopMenuReady(true);
    }, () => {
      if (!stopped) {
        reportStartup('desktop_menu_listener_failed');
        setError('无法监听桌面右键菜单。');
      }
    });
    return () => {
      stopped = true;
      clearTimeout(timer);
      desktopChanges.then((unlisten) => unlisten(), () => {});
      listener.then((unlisten) => unlisten(), () => {});
      dragPosition.then((unlisten) => unlisten(), () => {});
      desktopClick.then((unlisten) => unlisten(), () => {});
      hostChange.then((unlisten) => unlisten(), () => {});
      menuListeners.forEach((listener) => listener.then((unlisten) => unlisten(), () => {}));
    };
  }, []);

  useEffect(() => {
    if (takeoverStarted.current || !ready || preparingSurface || shapeReady !== surfaceRectangles || !desktopMenuReady || scanError || saved.error) return;
    takeoverStarted.current = true;
    startTakeover();
  }, [ready, preparingSurface, shapeReady, surfaceRectangles, desktopMenuReady, scanError, saved.error]);

  useEffect(() => {
    if (!layout.links.length) { setLinked([]); return; }
    let stopped = false;
    let timer;
    async function scan() {
      try {
        const items = await invoke('linked_items', { paths: layout.links });
        if (!stopped) setLinked(items);
      } catch {
        if (!stopped) setLinked([]);
      } finally {
        if (!stopped) timer = setTimeout(scan, 5000);
      }
    }
    scan();
    return () => { stopped = true; clearTimeout(timer); };
  }, [layout.links, mappedRefresh]);

  useEffect(() => {
    const folders = JSON.parse(mappedFolders);
    const timers = new Map();
    let stopped = false;
    setMapped((previous) => new Map(folders.filter((folder) => previous.has(folder)).map((folder) => [folder, previous.get(folder)])));
    async function scan(folder) {
      let snapshot;
      try { snapshot = { items: await invoke('mapped_items', { folder }) }; }
      catch { snapshot = { items: [], unavailable: true }; }
      if (stopped) return;
      setMapped((previous) => new Map(previous).set(folder, snapshot));
      // shortcut: poll each folder independently until large folders need change notifications.
      timers.set(folder, setTimeout(() => scan(folder), 2000));
    }
    folders.forEach(scan);
    return () => { stopped = true; timers.forEach(clearTimeout); };
  }, [mappedFolders, mappedRefresh]);

  async function transferToMapped(paths, target, mode) {
    if (transferring.current) { setError('请等待上一次文件操作完成。'); return; }
    transferring.current = true;
    setError('');
    try { await invoke('transfer_to_mapped_folder', { paths, folder: mappedFolder(target), mode }); }
    catch (message) { setError(String(message)); }
    finally { transferring.current = false; setMappedRefresh((n) => n + 1); }
  }

  function trackMenu() {
    setOpenMenus([...document.querySelectorAll('.panel-actions:popover-open')]);
  }

  function openBoxContextMenu(event, panel) {
    if (event.defaultPrevented || event.target.closest('input, .panel-actions')) return;
    event.preventDefault();
    if (!active || modalOpen || gesture.current) return;
    const id = event.target.closest('[data-box-tab]')?.dataset.boxTab ?? panel.id;
    const box = panelsById.get(id);
    if (!box) return;
    if (box.kind === 'mapped') {
      document.querySelector('.panel-actions:popover-open')?.hidePopover();
      openFileMenu(event, mappedFolder(box), true);
      return;
    }
    const menu = event.currentTarget.querySelector('.panel-context-menu');
    menu.dataset.boxId = id;
    menu.setAttribute('aria-label', `${box.name}的右键菜单`);
    if (!menu.matches(':popover-open')) menu.showPopover({ source: event.target.closest('button') ?? event.currentTarget });
    const keyboardAnchor = event.target.getBoundingClientRect();
    const x = event.button === 2 ? event.clientX : keyboardAnchor.left;
    const y = event.button === 2 ? event.clientY : keyboardAnchor.bottom;
    const area = areaAt(x, y) ?? primary;
    menu.style.left = `${area.x + Math.max(0, Math.min(x - area.x, area.width - menu.offsetWidth))}px`;
    menu.style.top = `${area.y + Math.max(0, Math.min(y - area.y, area.height - menu.offsetHeight))}px`;
    menu.querySelector('button').focus({ preventScroll: true });
    trackMenu();
  }

  async function save(next, report = setError) {
    if (saved.error) return false;
    if (savingLayout.current) { report('正在保存布局，请稍候重试。'); return false; }
    savingLayout.current = true;
    try {
      next = { ...next, homeScreen: next.homeScreen ?? home };
      await storeLayout(storage, next);
      latestLayout.current = next;
      setLayout(next);
      setError('');
      return true;
    } catch {
      report('布局未保存，本次改动未应用。');
      return false;
    } finally { savingLayout.current = false; }
  }

  useEffect(() => {
    if (!active || !ready || saved.error || editingLayout || gesture.current) return;
    const legacy = layout.panels.find((p) => p.kind === 'control' && !p.oceanSized);
    const area = screens.find((s) => s.id === (legacy?.screen ?? home));
    if (!area) return;
    const peers = layout.panels.filter((p) => (p.screen ?? home) === area.id);
    const next = legacy ? upgradeControlPanel({ ...layout, panels: peers }, area) : null;
    if (next && next.panels !== peers) save({ ...layout, panels: layout.panels.map((p) => p === legacy ? next.panels.find((q) => q.id === p.id) : p) });
    else if (home && !layout.homeScreen && (layout.panels.length || layout.desktopPlacement || layout.winrustDesktopPlacement)) save(layout);
  }, [active, ready, screens, home, editingLayout, layout, saved.error]);

  onNativeDragPosition.current = (position) => {
    const job = gesture.current;
    if (!job?.nativeActive) return;
    job.nativeInside = Boolean(position);
    if (position) {
      job.x = position[0] / bounds.scale;
      job.y = position[1] / bounds.scale;
      job.frame ??= requestAnimationFrame(() => paintFileDrag(job));
    } else {
      if (job.frame != null) cancelAnimationFrame(job.frame);
      job.frame = null;
      fileMarker.current.hidden = true;
      setOver(null);
    }
  };

  onNativeDrop.current = (payload) => {
    if (hideDesktopContents || editingLayout || modalOpen || fileBusy || gesture.current?.nativeActive) return;
    const position = payload.position && { clientX: payload.position.x / bounds.scale, clientY: payload.position.y / bounds.scale };
    const hit = position && at(position.clientX, position.clientY);
    const target = isWidget(hit?.kind) ? null : hit;
    const dropping = payload.type === 'enter' || payload.type === 'over';
    setOver(dropping && !mapped.get(mappedFolder(target))?.unavailable ? target?.id ?? null : null);
    if (payload.type === 'drop' && target && !saved.error) {
      if (target.kind === 'mapped') {
        // Wry reports COPY to Explorer; never delete the source behind that contract.
        transferToMapped(payload.paths, target, 'copy');
        return;
      }
      const known = new Map([...looseMetadata.keys()].map((path) => [path.toLowerCase(), path]));
      const paths = payload.paths.map((path) => known.get(path.toLowerCase()) ?? path);
      const external = paths.filter((path) => !desktop.some((item) => item.path === path));
      save(groupItems(layout, paths, target.id, external, dropOrder(target)));
    }
  };

  function positionPanel(id, position) {
    const next = sourcePanels.map((p) => p.id === id ? { ...p, ...position } : p);
    if (!editingLayout) return save({ ...layout, panels: next });
    setDraft(next);
    setLayoutError('');
  }

  async function createPanel(point, kind, folder, fromContextMenu = false) {
    const widget = isWidget(kind);
    if (widget && (!editingLayout || hasWidget(kind))) return;
    const position = sourcePanels.length < LIMIT ? placePanel(point, kind, fromContextMenu) : null;
    const label = folder ? '映射盒子' : componentLabels[kind ?? 'box'];
    if (!position) {
      (editingLayout ? setLayoutError : setError)(point ? `这里放不下${label}。` : `桌面没有足够空间放置${label}。`);
      return;
    }
    const panel = { id: crypto.randomUUID(), name: widget ? label : folder ? fileName(folder.replace(/[\\/]+$/, '')) : '新容器', ...savedPanelPosition(position, areaFor(position)),
      ...(widget && { kind }), ...(kind === 'control' && { oceanSized: true }), ...(folder && { kind: 'mapped', folder }) };
    const next = [...sourcePanels, panel];
    if (editingLayout) {
      setDraft(next);
      setLayoutSelection(new Set([panel.id]));
      setLayoutError('');
    } else if (await save({ ...layout, panels: next })) {
      setContentsHidden(false);
      if (!folder) setEditingTitle(panel.id);
    }
  }

  addMappedPanel.current = (folder, point) => { if (active && !editingLayout) createPanel(point, 'mapped', folder, !!point); };

  async function chooseMappedFolder(point) {
    if (pickingFolder.current || gesture.current || saved.error) return;
    if (sourcePanels.length >= LIMIT || !placePanel(point, 'mapped', !!point)) {
      setError('桌面没有足够空间放置映射盒子。');
      return;
    }
    pickingFolder.current = true;
    try {
      const folder = await invoke('pick_mapped_folder');
      if (folder) addMappedPanel.current(folder, point);
    } catch (message) { setError(String(message)); }
    finally { pickingFolder.current = false; }
  }

  async function relinkFolder(panel) {
    if (pickingFolder.current || savingLayout.current) return;
    pickingFolder.current = true;
    try {
      const folder = await invoke('pick_mapped_folder');
      if (folder && folder !== panel.folder) {
        const current = latestLayout.current;
        const replacement = rewriteFilePaths({ ...current, panels: [panel] }, [[panel.folder.replace(/[\\/]+$/, ''), folder.replace(/[\\/]+$/, '')]]).panels[0];
        await save({ ...current, panels: current.panels.map((box) => box.id === panel.id ? { ...replacement, folder, folderTrail: undefined } : box) });
      }
    } catch (message) { setError(String(message)); }
    finally { pickingFolder.current = false; }
  }

  onDesktopCreate.current = (kind, position) => {
    if (!active || editingLayout || modalOpen || fileBusy || pickingFolder.current) return;
    const point = position?.map((value) => value / bounds.scale);
    if (kind === 'mapped') chooseMappedFolder(point);
    else createPanel(point, undefined, undefined, true);
  };

  onDesktopEdit.current = (position) => {
    if (!active || editingLayout || modalOpen || fileBusy || pickingFolder.current || savingLayout.current || gesture.current || document.querySelector('.panel-title-field')) return;
    setFileRename(null);
    document.querySelectorAll('.panel-actions:popover-open').forEach((menu) => menu.hidePopover());
    desktopMarquee.current = null;
    setMarquee(null);
    setOver(null);
    setLayoutError('');
    setLayoutSelection(emptySelection.paths);
    const screen = position ? areaAt(...position.map((value) => value / bounds.scale))?.id : undefined;
    setEditorScreen(screen);
    setPreviewScreenId(screen);
    setDraft(layout.panels);
  };

  async function closeLayout(apply) {
    finish(null, true);
    if (savingLayout.current) return;
    if (!apply || draft === layout.panels || await save({ ...layout, panels: draft }, setLayoutError)) {
      if (apply && layout.panels.find((p) => p.kind === 'pomodoro')?.id !== draft.find((p) => p.kind === 'pomodoro')?.id) actOnPomodoro('clear');
      if (apply) for (const id of pinnedNotes) {
        if (!draft.some((panel) => panel.id === id)) invoke('set_note_card_pin', { id }).catch((message) => setError(String(message)));
      }
      try { localStorage.removeItem(layoutDraftKey); } catch { /* The committed layout stays intact. */ }
      setDraft(null);
    }
  }

  function previewPoint(event) {
    if (!editingLayout) return [event.clientX, event.clientY];
    const { left, top } = editorStage.current.getBoundingClientRect();
    return [previewFrame.x + (event.clientX - left) / previewScale, previewFrame.y + (event.clientY - top) / previewScale];
  }

  function switchPreview(area) {
    finish(null, true);
    setPreviewScreenId(area.id);
    setLayoutSelection(emptySelection.paths);
    setLayoutError('');
  }

  function moveToScreen(panel, area, screenNumber) {
    finish(null, true);
    const peers = otherPanels(panel).filter((p) => areaFor(p) === area).map((p) => onScreen(p, area));
    const relative = onScreen(panel, previewArea);
    const position = fits(relative, peers, area) ? relative : freePosition(peers, area, panel);
    if (!position) {
      setLayoutError(`${screenNumber} 号屏没有足够的空间放置「${panel.name}」。`);
      return;
    }
    positionPanel(panel.frameId ?? panel.id, savedPanelPosition(onCanvas(position, area), area));
    setPreviewScreenId(area.id);
  }

  function finishTitleEdit(panel, value) {
    setEditingTitle(null);
    const name = value.trim();
    if (value === panel.name || !name || name === panel.name) return;
    save({ ...layout, panels: layout.panels.map((p) => p.id === panel.id ? { ...p, name } : p) });
  }

  function begin(event, details) {
    if (!active || event.button !== 0 || gesture.current) return;
    skipClick.current = false;
    const element = event.currentTarget;
    const scale = editingLayout ? previewScale : 1;
    const members = details.panel && (details.resize ? [details.panel] : layoutGroup(details.panel));
    if (editingLayout && details.panel && !event.ctrlKey && !layoutSelection.has(frameKey(details.panel))) {
      selectLayoutPanel(details.panel, event);
    }
    let anchor;
    let paths;
    if (details.path) {
      const rows = details.mappedId
        ? element.closest('.panel-items').querySelectorAll('li[data-path]')
        : element.closest('.workbench').querySelectorAll('.container-panel:not([data-mapped]) .panel-items li[data-path]');
      paths = selection.mappedId === details.mappedId && selection.paths.has(details.path) ? [
        ...(details.mappedId ? [] : desktopOrder),
        ...Array.from(rows, (row) => row.dataset.path),
      ].filter((path) => selection.paths.has(path)) : [details.path];
    }
    if (details.path && event.pointerType === 'mouse') {
      const icon = element.querySelector('.item-image > *').getBoundingClientRect();
      const name = element.querySelector('.desktop-name, .item-name').getBoundingClientRect();
      const label = name.left >= icon.right ? event.clientX >= name.left : event.clientY >= name.top;
      const hit = label ? name : icon;
      anchor = { label, ratio: [(event.clientX - hit.left) / Math.max(1, hit.width),
        (event.clientY - hit.top) / Math.max(1, hit.height)] };
    }
    element.setPointerCapture(event.pointerId);
    gesture.current = { ...details, paths, scale, members, ctrlKey: event.ctrlKey, fromX: event.clientX, fromY: event.clientY, pointer: event.pointerId, element, anchor };
  }

  function selectLayoutPanel(panel, { ctrlKey }) {
    setLayoutSelection((paths) => clickSelection({ paths }, frameKey(panel), [], { ctrlKey }).paths);
  }

  function beginLayoutMarquee(event) {
    if (event.target.closest('.container-panel') || !placementAreaAt(...previewPoint(event))) return;
    const { left, top } = editorStage.current.getBoundingClientRect();
    const x = left + (previewArea.x - previewFrame.x) * previewScale;
    const y = top + (previewArea.y - previewFrame.y) * previewScale;
    begin(event, { marquee: true, layoutMarquee: true, previous: { paths: layoutSelection }, shiftKey: event.shiftKey,
      limits: { left: x, top: y, right: x + previewArea.width * previewScale, bottom: y + previewArea.height * previewScale } });
  }

  function beginPanelMarquee(event) {
    if (event.pointerType !== 'mouse' || event.target.closest('button, input, .panel-actions, .panel-header, .detail-heading')) return;
    const scope = event.currentTarget;
    const items = scope.querySelector('.panel-items');
    if (event.target === items) {
      const { left } = items.getBoundingClientRect();
      const contentLeft = left + items.clientLeft;
      if (event.clientX < contentLeft || event.clientX >= contentLeft + items.clientWidth) return;
    }
    begin(event, { marquee: true, scope, items, previous: selection, mappedId: scope.hasAttribute('data-mapped') ? scope.dataset.panel : undefined, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey });
  }

  function paintMarquee(job, x, y) {
    const desktop = !job.scope && !job.layoutMarquee;
    const limits = job.limits ?? job.scope?.getBoundingClientRect() ?? { left: 0, top: 0, right: bounds.width, bottom: bounds.height };
    x = Math.max(limits.left, Math.min(limits.right, x));
    y = Math.max(limits.top, Math.min(limits.bottom, y));
    const box = { left: Math.min(job.fromX, x), top: Math.min(job.fromY, y), right: Math.max(job.fromX, x), bottom: Math.max(job.fromY, y) };
    if (job.layoutMarquee) {
      const [left, top] = previewPoint({ clientX: box.left, clientY: box.top });
      const [right, bottom] = previewPoint({ clientX: box.right, clientY: box.bottom });
      const hits = previewPanels.filter((p) => intersectsSelection({ left, top, right, bottom },
        { left: p.x, top: p.y, right: p.x + p.width, bottom: p.y + p.height })).map(frameKey);
      setLayoutSelection(boxSelection(job.previous, hits, job).paths);
      setMarquee({ layout: true, left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top });
      return;
    }
    const hitBox = { ...box };
    if (!desktop) {
      const scroll = job.items.getBoundingClientRect();
      const heading = job.items.querySelector('.detail-heading');
      hitBox.top = Math.max(box.top, scroll.top, heading?.getBoundingClientRect().bottom ?? scroll.top);
      hitBox.bottom = Math.min(box.bottom, scroll.bottom);
      hitBox.left = Math.max(box.left, scroll.left + job.items.clientLeft);
      hitBox.right = Math.min(box.right, scroll.left + job.items.clientLeft + job.items.clientWidth);
    }
    const hits = [];
    const rows = desktop ? document.querySelectorAll('.desktop-tile') : job.items.querySelectorAll('li[data-path]');
    for (const row of rows) {
      const face = row.querySelector(desktop ? '.desktop-face' : '.file-row');
      if (intersectsSelection(hitBox, face.getBoundingClientRect())) hits.push(row.dataset.path);
    }
    const previous = job.previous.mappedId === job.mappedId ? job.previous : emptySelection;
    const next = { ...boxSelection(previous, hits, job), mappedId: job.mappedId };
    setSelection(next);
    setMarquee({ desktop, left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top });
    return next.paths.size > 0;
  }

  onDesktopPointer.current = ({ phase, position, ctrlKey, shiftKey }) => {
    if (editingLayout || modalOpen) return;
    if (phase === 'down' || phase === 'context') renameInput.current?.blur();
    const [x, y] = position.map((value) => value / bounds.scale);
    if (phase === 'down' || phase === 'context') {
      document.querySelector('.panel-title-field')?.blur();
      document.querySelectorAll('.panel-actions:popover-open').forEach((menu) => menu.hidePopover());
      window.dispatchEvent(new Event('nexus-desktop-blank'));
      desktopMarquee.current = phase === 'down' ? { fromX: x, fromY: y, previous: selection, ctrlKey, shiftKey } : null;
      setMarquee(null);
      if (!ctrlKey && !shiftKey) setSelection(emptySelection);
      return;
    }
    const job = desktopMarquee.current;
    if (!job) return;
    let hasSelection = false;
    if (job.started || Math.hypot(x - job.fromX, y - job.fromY) >= 5) {
      job.started = true;
      if (!hideDesktopContents) hasSelection = paintMarquee(job, x, y);
    }
    if (phase === 'double' && !job.started && active && doubleClick && !gesture.current && !fileBusy) {
      desktopMarquee.current = null;
      setMarquee(null);
      setSelection(emptySelection);
      setContentsHidden((hidden) => !hidden);
      return;
    }
    if (phase === 'up' || phase === 'double') {
      desktopMarquee.current = null;
      setMarquee(null);
      if (active && !hideDesktopContents && (!job.started || hasSelection)) {
        // Native desktop clicks bypass WebView2; blank space also needs focus for paste.
        workbenchElement.current.focus({ preventScroll: true });
        getCurrentWebview().setFocus().catch((message) => setError(String(message)));
      }
    }
  };

  const otherPanels = (panel) => panels.filter((p) => p.id !== panel.id);
  function dragPlacement(members, dx, dy, resize, area) {
    const raw = members.map((panel) => placement(panel, dx, dy, resize));
    if (!area) return { raw, positions: raw, valid: false };
    const memberIds = new Set(members.map(frameKey));
    const others = panels.filter((p) => !memberIds.has(frameKey(p)) && areaFor(p) === area);
    const peers = others.map((p) => onScreen(p, area));
    const local = raw.map((rect) => onScreen(rect, area));
    const tolerance = Math.min(16, 8 / previewScale);
    const result = local.length > 1 ? guidedGroupPlacement(local, peers, area, tolerance)
      : editingLayout ? guidedPlacement(local[0], peers, area, resize, tolerance)
        : { position: magneticPlacement(local[0], peers, area, resize) };
    const snapped = result.positions ?? [result.position];
    return { raw, positions: snapped.map((rect, index) => rect === local[index] ? raw[index] : onCanvas(rect, area)),
      valid: snapped.every((rect) => fits(rect, peers, area)), guides: result.guides?.map(({ axis, at, from, to }) => ({
        axis, at: at + area[axis], from: from + area[axis === 'x' ? 'y' : 'x'], to: to + area[axis === 'x' ? 'y' : 'x'],
      })) };
  }

  function commitPanelPositions(members, positions, area) {
    const positionsById = new Map(members.map((panel, index) => [frameKey(panel), savedPanelPosition(positions[index], area)]));
    if (members.length === 1) return positionPanel(frameKey(members[0]), positionsById.get(frameKey(members[0])));
    setDraft(sourcePanels.map((panel) => positionsById.has(panel.id) ? { ...panel, ...positionsById.get(panel.id) } : panel));
    setLayoutError('');
  }

  function dropOrder(target, before) {
    if (target.sort?.field !== 'manual' && !Array.isArray(target.manualOrder)) return undefined;
    const order = Array.isArray(target.manualOrder) ? target.manualOrder : [];
    const items = manualItems([...byGroup.get(target.id), ...order], order);
    return { items, before };
  }

  function fileDropAt(x, y, job) {
    const target = at(x, y);
    if (isWidget(target?.kind)) return { blocked: true };
    const sameBox = target && (target.kind === 'mapped' ? target.id === job.mappedId
      : !job.mappedId && job.paths.every((path) => layout.groups[path] === target.id));
    if (target?.kind === 'mapped' && !sameBox) return { target };
    const manual = target?.sort?.field === 'manual';
    if (!sameBox && !manual) return { target, sameBox };
    const scroller = document.querySelector(`[data-panel="${CSS.escape(target.id)}"] .panel-items`);
    const insertion = scroller && fileInsertion(scroller, x, y);
    if (!insertion || !sameBox) return { target, scroller, insertion, sameBox };
    const items = Array.from(scroller.querySelector('.item-list').children, (row) => row.dataset.path);
    const order = insertManualItems(items, job.paths, insertion.before);
    if (order.every((path, index) => path === items[index])) return { target, scroller, sameBox };
    const manualOrder = target.kind === 'mapped'
      ? [...order, ...(target.manualOrder ?? []).filter((path) => !items.includes(path))]
      : manual ? insertManualItems(dropOrder(target).items, job.paths, insertion.before) : order;
    return { target, scroller, insertion, sameBox, manualOrder };
  }

  function startFileDrag(job) {
    const rect = job.element.getBoundingClientRect();
    job.offsetX = job.fromX - rect.left;
    job.offsetY = job.fromY - rect.top;
    const ghost = fileGhost.current;
    ghost.removeAttribute('style');
    delete ghost.dataset.view;
    ghost.replaceChildren();
    ghost.classList.toggle('group-drag-ghost', job.paths.length > 1);
    if (job.paths.length > 1) {
      const selectedPaths = new Set(job.paths);
      const parts = [];
      for (const row of job.element.closest('.workbench').querySelectorAll('.desktop-tile, .panel-items li[data-path]')) {
        const mappedPanel = row.closest('[data-mapped]');
        if (mappedPanel?.dataset.panel !== job.mappedId || !selectedPaths.has(row.dataset.path)) continue;
        const scroll = row.closest('.panel-items');
        const view = row.closest('.item-list').dataset.view;
        const face = row.querySelector(view === 'desktop' ? '.desktop-face' : view === 'icons' ? '.item-label' : '.file-row');
        if (!face) continue;
        const rect = face.getBoundingClientRect();
        const clip = scroll?.getBoundingClientRect();
        const heading = scroll?.querySelector('.detail-heading')?.getBoundingClientRect();
        const left = Math.max(0, rect.left, clip?.left ?? 0);
        const top = Math.max(0, rect.top, clip?.top ?? 0, heading?.bottom ?? 0);
        const right = Math.min(bounds.width, rect.right, clip ? clip.left + scroll.clientWidth : bounds.width);
        const bottom = Math.min(bounds.height, rect.bottom, clip?.bottom ?? bounds.height);
        if (left < right && top < bottom) parts.push({ row, view, face, rect, area: [left, top, right, bottom] });
      }
      const geometry = previewBounds(parts, job.fromX, job.fromY);
      if (job.nativeActive) {
        job.groupPreview = nativeGroupPreview(parts, geometry, bounds.scale);
      } else if (geometry) {
        const { left, top, width, height, hotspot: [x, y], radius } = geometry;
        job.ghostOffset = geometry.hotspot;
        Object.assign(ghost.style, { width: `${width}px`, height: `${height}px`, maskImage: `radial-gradient(circle ${radius}px at ${x}px ${y}px, rgb(0 0 0 / 98%), rgb(0 0 0 / 64%) 25%, rgb(0 0 0 / 40%) 50%, rgb(0 0 0 / 25%) 75%, rgb(0 0 0 / 20%))` });
        ghost.replaceChildren(...parts.map(({ row, view, face, rect, area }) => {
          const part = document.createElement('div');
          const style = getComputedStyle(row);
          part.className = view === 'desktop' ? 'group-drag-part desktop-tile' : 'group-drag-part item-list';
          part.dataset.view = view;
          Object.assign(part.style, { left: `${rect.left - left}px`, top: `${rect.top - top}px`, width: `${rect.width}px`, height: `${rect.height}px`, clipPath: `inset(${area[1] - rect.top}px ${rect.right - area[2]}px ${rect.bottom - area[3]}px ${area[0] - rect.left}px)` });
          for (const name of ['--icon-size', '--desktop-icon-size', '--detail-columns']) part.style.setProperty(name, style.getPropertyValue(name));
          part.append(face.cloneNode(true));
          return part;
        }));
      }
    } else if (!job.nativeActive) {
      const style = getComputedStyle(job.element);
      ghost.dataset.view = job.element.closest('.item-list').dataset.view;
      ghost.style.width = `${rect.width}px`;
      ghost.style.setProperty('--icon-size', style.getPropertyValue('--icon-size'));
      ghost.style.setProperty('--detail-columns', style.getPropertyValue('--detail-columns'));
      ghost.replaceChildren(job.element.cloneNode(true));
    }
    setDragged(new Set(job.paths));
    setError('');
    if (job.mappedId !== selection.mappedId || !job.paths.includes(selection.anchor) || !selection.paths.has(job.path)) {
      setSelection({ paths: new Set(job.paths), anchor: job.path, mappedId: job.mappedId });
    }
  }

  function paintFileDrag(job) {
    job.frame = null;
    if (job.nativeActive && !job.nativeInside) return;
    const { x, y, offsetX, offsetY } = job;
    if (!job.nativeActive) {
      const ghost = fileGhost.current;
      const [left, top] = job.ghostOffset ?? [offsetX, offsetY];
      ghost.style.transform = `translate3d(${x - left}px, ${y - top}px, 0)`;
      ghost.hidden = false;
      if (winrust) setFileGhostPosition([x, y]);
    }
    const { target, scroller, insertion, sameBox } = fileDropAt(x, y, job);
    const marker = fileMarker.current;
    marker.hidden = !insertion;
    if (insertion) {
      const [left, top, width, height] = insertion.rect;
      Object.assign(marker.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    }
    setOver(!insertion && !sameBox && !mapped.get(mappedFolder(target))?.unavailable ? target?.id ?? null : null);
    if (scroller) {
      const { top, bottom } = scroller.getBoundingClientRect();
      const step = y < top + 22 ? -5 : y > bottom - 22 ? 5 : 0;
      const previous = scroller.scrollTop;
      if (step) scroller.scrollTop += step;
      if (previous !== scroller.scrollTop) job.frame = requestAnimationFrame(() => paintFileDrag(job));
    }
  }

  function runNativeDrag(job) {
    invoke('drag_file', { path: job.path, paths: job.paths, anchor: job.anchor, groupPreview: job.groupPreview ?? null }).then((result) => {
      if (gesture.current !== job) return;
      job.nativeActive = false;
      if (result.kind === 'returned') {
        job.transferMode = result.mode;
        const [x, y] = result.position;
        finishLatest.current({ pointerId: job.pointer, clientX: x / bounds.scale, clientY: y / bounds.scale });
      } else finishLatest.current(null, true);
    }, (message) => {
      if (gesture.current !== job) return;
      job.nativeActive = false;
      finishLatest.current(null, true);
      setError(String(message));
    });
  }

  async function changeStack(panel, change) {
    const current = latestLayout.current;
    const stack = current.boxStacks[panel.frameId];
    if (await save({ ...current, boxStacks: { ...current.boxStacks, [panel.frameId]: { ...stack, ...change } } }) && change.active) setSelection(emptySelection);
  }

  async function detachTab(panel, id, position) {
    if (!position) { setError('桌面没有足够空间移出盒子。'); return; }
    if (await save(splitPanel(latestLayout.current, id, savedPanelPosition(position, areaFor(position))))) setSelection(emptySelection);
  }

  function combineTarget(job, x, y) {
    if (!job.combine) return null;
    for (const title of workbenchElement.current.querySelectorAll('[data-box-title]')) {
      if (title.dataset.boxTitle === job.panel.id) continue;
      const { left, top, right, bottom } = title.getBoundingClientRect();
      if (x >= left && x < right && y >= top && y < bottom) return title.dataset.boxTitle;
    }
    return null;
  }

  function tabDrop(job, x, y, scroll = false) {
    const strip = job.element.closest('.box-tabs');
    const { left, top, right, bottom } = strip.getBoundingClientRect();
    if (x >= left && x < right && y >= top && y < bottom) {
      const beforeScroll = strip.scrollLeft;
      if (scroll) strip.scrollLeft += x < left + 14 ? -7 : x >= right - 14 ? 7 : 0;
      const tabs = [...strip.querySelectorAll('[data-box-tab]')].filter((tab) => tab !== job.element);
      const next = tabs.find((tab) => {
        const rect = tab.getBoundingClientRect();
        return x < (rect.left + rect.right) / 2;
      });
      const edge = next?.getBoundingClientRect().left ?? tabs.at(-1)?.getBoundingClientRect().right;
      return { before: next?.dataset.boxTab, marker: { left: Math.max(left, Math.min(right - 2, edge - 2)), top: top + 3, width: 2, height: bottom - top - 6 },
        scrolling: strip.scrollLeft !== beforeScroll };
    }
    if (!outsideStack(strip.closest('.container-panel').getBoundingClientRect(), x, y)) return {};
    const position = at(x, y) ? null : detachPosition(panelsById.get(job.tab), [x, y]);
    return { position };
  }

  function pointerMove(event) {
    const job = gesture.current;
    if (!job || job.pointer !== event.pointerId) return;
    const dx = event.clientX - job.fromX;
    const dy = event.clientY - job.fromY;
    if (!job.started && Math.hypot(dx, dy) < 5) return;
    if (job.marquee) {
      job.x = event.clientX;
      job.y = event.clientY;
      job.frame ??= requestAnimationFrame(() => {
        job.frame = null;
        paintMarquee(job, job.x, job.y);
      });
    } else if (job.path) {
      if (!job.started) {
        job.nativeActive = event.isTrusted && event.pointerType === 'mouse';
        job.started = true;
        startFileDrag(job);
        if (job.nativeActive) runNativeDrag(job);
      }
      if (job.nativeActive) return;
      job.x = event.clientX;
      job.y = event.clientY;
      job.frame ??= requestAnimationFrame(() => paintFileDrag(job));
    } else if (job.tab) {
      job.x = event.clientX;
      job.y = event.clientY;
      const paint = () => {
        job.frame = null;
        const target = tabDrop(job, job.x, job.y, true);
        setMoving({ tab: target });
        if (target.scrolling) job.frame = requestAnimationFrame(paint);
      };
      job.frame ??= requestAnimationFrame(paint);
    } else if (job.add) {
      setMoving({ point: previewPoint(event), add: job.add });
    } else {
      job.dx = dx / job.scale;
      job.dy = dy / job.scale;
      job.x = event.clientX;
      job.y = event.clientY;
      job.frame ??= requestAnimationFrame(() => {
        job.frame = null;
        setMoving({ members: job.members, dx: job.dx, dy: job.dy, resize: job.resize, point: previewPoint({ clientX: job.x, clientY: job.y }), combine: combineTarget(job, job.x, job.y) });
      });
    }
    job.started = true;
  }

  function finish(event, cancelled = false) {
    const job = gesture.current;
    // The system loop owns release and cancellation after it takes mouse capture.
    if (!job || job.nativeActive || (event && job.pointer !== event.pointerId)) return;
    gesture.current = null;
    if (job.frame != null) cancelAnimationFrame(job.frame);
    if (job.element.hasPointerCapture(job.pointer)) job.element.releasePointerCapture(job.pointer);
    if (job.started) skipClick.current = true;
    if (job.marquee) {
      if (cancelled) {
        if (job.layoutMarquee) setLayoutSelection(job.previous.paths);
        else if (job.started) setSelection(job.previous);
      } else if (job.started) paintMarquee(job, event.clientX, event.clientY);
      else if (job.layoutMarquee && !job.ctrlKey && !job.shiftKey) setLayoutSelection(emptySelection.paths);
      setMarquee(null);
      return;
    }
    if (editingLayout && job.panel && !job.resize && !job.started && !cancelled) selectLayoutPanel(job.panel, job);
    if (job.started && !cancelled) {
      if (job.path) {
        const { target, insertion, sameBox, manualOrder, blocked } = fileDropAt(event.clientX, event.clientY, job);
        const references = job.mappedId ? job.paths.filter((path) => !desktop.some((item) => item.path.toLowerCase() === path.toLowerCase())) : [];
        const destination = areaAt(event.clientX, event.clientY);
        if (target && !sameBox) {
          if (target.kind === 'mapped') transferToMapped(job.paths, target, job.transferMode ?? 'copy');
          else save(groupItems(layout, job.paths, target.id, references, dropOrder(target, insertion?.before)));
        } else if (!blocked && !target && destination) {
          const next = references.length || job.paths.some((path) => layout.groups[path])
            ? groupItems(layout, job.paths, null, references) : layout;
          if (!desktopData.automatic) {
            const [width, height] = spacing;
            const grid = desktopData.grid ? [0, 0] : null;
            const selected = new Set(job.paths);
            const primary = tiles.find(({ path }) => path === job.path);
            const items = job.paths.map((path) => {
              const tile = primary && tiles.find((tile) => tile.path === path);
              return { path, offset: path === job.path ? [0, 0] : tile ? [tile.x - primary.x, tile.y - primary.y] : null };
            });
            const origin = [event.clientX - (primary ? job.offsetX : width / 2), event.clientY - (primary ? job.offsetY : height / 2)];
            const positions = dropTiles(items, origin, { width, height }, grid,
              [...panels, ...tiles.filter(({ path }) => !selected.has(path))], destination);
            if (positions) {
              save({ ...next, [placementKey]: { sortKey: desktopData.sort_key, positions: retainDesktopPositions(tiles, screens, overrides, positions) } });
            } else if (job.paths.length === 1 && next !== layout) save(next);
            else if (job.paths.length > 1) setError('这里放不下所有选中项目，已保留原位置。');
          } else if (next !== layout) save(next);
        } else if (manualOrder) {
          positionPanel(target.id, { sort: { ...target.sort, field: 'manual' }, manualOrder });
        }
      } else if (job.tab) {
        const target = tabDrop(job, event.clientX, event.clientY);
        if (target.position) detachTab(job.panel, job.tab, target.position);
        else if (target.marker) {
          const { tabs } = boxStacks[job.panel.frameId];
          const next = reorderTabs(tabs, job.tab, target.before);
          if (next.some((id, index) => id !== tabs[index])) changeStack(job.panel, { tabs: next });
        }
      } else if (job.add) {
        const point = previewPoint(event);
        if (placementAreaAt(...point)) createPanel(point, job.add);
      } else {
        const target = combineTarget(job, event.clientX, event.clientY);
        if (target) {
          const current = latestLayout.current;
          const next = combinePanels(current, job.panel.id, target);
          if (next !== current) save(next).then((saved) => { if (saved) setSelection(emptySelection); });
        } else {
          const area = job.resize ? areaFor(job.panel) : placementAreaAt(...previewPoint(event));
          const { positions, valid } = dragPlacement(job.members, (event.clientX - job.fromX) / job.scale, (event.clientY - job.fromY) / job.scale, job.resize, area);
          if (valid) commitPanelPositions(job.members, positions, area);
        }
      }
    }
    if (job.path) {
      fileGhost.current.hidden = true;
      fileGhost.current.replaceChildren();
      fileMarker.current.hidden = true;
      setFileGhostPosition(null);
    }
    setMoving(null);
    setDragged(null);
    setOver(null);
  }

  finishLatest.current = finish;

  function adjustByKey(event, panel, resize) {
    const delta = directions[event.key];
    if (!active || !delta || (resize && !(delta[0] ? /[ew]/ : /[ns]/).test(resize))) return;
    if (editingLayout && !layoutSelection.has(frameKey(panel))) selectLayoutPanel(panel, {});
    event.preventDefault();
    const step = event.shiftKey ? 1 : 10;
    const members = resize ? [panel] : layoutGroup(panel);
    const positions = members.map((member) => placement(member, delta[0] * step, delta[1] * step, resize));
    const area = editingLayout ? previewArea : resize ? areaFor(panel) : areaFor(positions[0]);
    const others = panels.filter((p) => !members.includes(p));
    if (area && positions.every((rect) => fitsArea(rect, others, area))) commitPanelPositions(members, positions, area);
  }

  async function applyFileAction(paths, name) {
    if (fileBusy || savingLayout.current) return;
    const renaming = name !== undefined;
    setFileBusy(true);
    setError('');
    try {
      const result = await (renaming ? invoke('rename_file_items', { paths, name }) : invoke('recycle_file_items', { paths }));
      const changed = renaming ? result.changes.map(([from]) => from) : result.removed;
      if (result.error && !changed.length) throw result.error;
      let warning = result.error && `${changed.length} 项已${renaming ? '改名' : '移到回收站'}。${result.error}`;
      if (renaming && changed.length) {
        let current = latestLayout.current;
        if (!desktopData.automatic && tiles.some(({ path }) => changed.includes(path))) {
          const existing = current[placementKey];
          const positions = retainDesktopPositions(tiles, screens, existing?.sortKey === desktopData.sort_key ? existing.positions : undefined);
          current = { ...current, [placementKey]: { sortKey: desktopData.sort_key, positions } };
        }
        const next = rewriteFilePaths(current, result.changes);
        if (!await save(next, () => {})) {
          latestLayout.current = next;
          setLayout(next);
          warning = [warning, '文件已改名，但布局未能保存。'].filter(Boolean).join(' ');
        }
      }
      const removed = new Set(changed);
      const replacements = new Map(result.changes);
      setSelection((previous) => {
        const update = (path) => replacements.get(path) ?? (removed.has(path) ? null : path);
        return { ...previous, paths: new Set([...previous.paths].map(update).filter(Boolean)), anchor: update(previous.anchor) };
      });
      if (renaming) setFileRename(null);
      if (warning) setError(warning);
    } catch (message) {
      setError(String(message));
    } finally {
      refreshDesktop.current?.();
      setMappedRefresh((n) => n + 1);
      setFileBusy(false);
    }
  }

  function selectedFilePaths() {
    const selected = workbenchElement.current.querySelectorAll('.panel-items .file-row[aria-pressed="true"]');
    return [...new Set([
      ...(!selection.mappedId ? desktopOrder.filter((path) => selection.paths.has(path)) : []),
      ...Array.from(selected, (row) => row.closest('[data-path]').dataset.path),
    ])];
  }

  handleFileKeyboard.current = (e) => {
    const clipboardAction = e.ctrlKey && ({ c: 'copy', x: 'cut', v: 'paste' })[e.key.toLowerCase()];
    if (!(clipboardAction || ['F2', 'Delete'].includes(e.key)) || e.defaultPrevented || e.repeat || e.isComposing
      || (e.ctrlKey && !clipboardAction) || e.altKey || e.shiftKey || e.metaKey || !active || editingLayout || editingTitle || modalOpen || fileRename
      || fileBusy || saved.error || gesture.current || desktopMarquee.current || openMenus.length
      || pickingFolder.current || transferring.current || e.target.closest?.('input, textarea, [contenteditable], button:not(.file-row):not(.box-tab[aria-selected="true"])')) return;
    if (clipboardAction) {
      if (hideDesktopContents) return;
      const panel = e.target.closest?.('.container-panel');
      const folder = mappedTrails.get(panel?.dataset.mapped)?.at(-1);
      if (clipboardAction === 'paste' && panel && !folder) return;
      const paths = clipboardAction === 'paste' ? (folder ? [folder] : []) : selectedFilePaths();
      if (clipboardAction !== 'paste' && !paths.length) return;
      e.preventDefault();
      setFileBusy(true);
      setError('');
      invoke('file_clipboard', { action: clipboardAction, paths }).catch((message) => setError(String(message))).finally(() => {
        if (clipboardAction === 'paste') {
          refreshDesktop.current?.();
          setMappedRefresh((n) => n + 1);
        }
        setFileBusy(false);
      });
      return;
    }
    if (e.target.closest?.('button:not(.file-row)')) return;
    const paths = selectedFilePaths();
    if (!paths.length) return;
    e.preventDefault();
    if (e.key === 'Delete') {
      applyFileAction(paths);
      return;
    }
    const rows = [...workbenchElement.current.querySelectorAll('.file-row[aria-pressed="true"]')];
    const pathOf = (row) => row?.closest('[data-path]')?.dataset.path;
    const focused = e.target.closest?.('.file-row[aria-pressed="true"]');
    const row = focused ?? rows.find((row) => pathOf(row) === selection.anchor) ?? rows.find((row) => pathOf(row) === paths[0]);
    const primary = pathOf(row);
    if (!row || !paths.includes(primary)) return;
    const name = fileName(primary);
    const dot = metadata.get(primary)?.directory ? -1 : name.lastIndexOf('.');
    const selectedLength = dot > 0 ? dot : name.length;
    const label = row.querySelector('.desktop-name, .item-name');
    const centered = row.matches('.desktop-tile, [data-view="icons"] .file-row');
    const track = centered ? row : label.parentElement;
    const scroll = row.closest('.panel-items');
    const clip = scroll?.getBoundingClientRect();
    const text = label.getBoundingClientRect();
    if (clip && (text.top < (scroll.querySelector('.detail-heading')?.getBoundingClientRect().bottom ?? clip.top) || text.bottom > clip.bottom)) {
      row.scrollIntoView({ block: 'center', inline: 'nearest' });
    }
    setError('');
    setFileRename({ row, label, centered, track, scroll, paths, initialName: paths.length === 1 ? name : name.slice(0, selectedLength), selectedLength });
  };

  function openSettings() {
    return invoke('open_settings').catch((message) => setError(String(message)));
  }

  function openItem(path) {
    return invoke('open_desktop_item', { path }).catch((message) => setError(String(message)));
  }

  async function navigateMapped(panel, path, source) {
    if (!active || editingLayout || fileBusy || gesture.current || transferring.current) return;
    const current = latestLayout.current;
    const box = current.panels.find(({ id }) => id === panel.id);
    if (!box || box.folder !== panel.folder) return;
    const next = followMappedFolder(box, path);
    if (next === box) return;
    source.closest('.container-panel')?.focus({ preventScroll: true });
    if (await save({ ...current, panels: current.panels.map((item) => item === box ? next : item) })) setSelection(emptySelection);
  }

  function fileOpenHandlers(path, mappedPanel) {
    const open = (event) => {
      if (mappedPanel && mappedInPlace && metadata.get(path)?.directory) navigateMapped(mappedPanel, path, event.currentTarget);
      else openItem(path);
    };
    return {
      onDoubleClick: (e) => { if (!skipClick.current && !e.ctrlKey && !e.shiftKey) open(e); },
      onKeyDown: (e) => { if (e.key === 'Enter' && !e.repeat) { e.preventDefault(); open(e); } },
    };
  }

  function openFileMenu(event, path, background = false) {
    event.preventDefault();
    if (!event.isTrusted) return;
    const row = (background ? event.target : event.currentTarget).getBoundingClientRect();
    const point = event.button === 2 ? [event.clientX, event.clientY] : [row.left + 8, row.bottom];
    const position = point.map((value) => Math.round(value * window.devicePixelRatio));
    const selected = !background && event.currentTarget.getAttribute('aria-pressed') === 'true';
    const paths = selected ? selectedFilePaths() : [path];
    const mappedId = event.currentTarget.closest('[data-mapped]')?.dataset.panel;
    if (!background && !selected) setSelection({ paths: new Set([path]), anchor: path, mappedId });
    setError('');
    invoke('show_file_menu', { paths, position, extended: event.button === 2 && event.shiftKey, background })
      .then((recycleSelection) => {
        if (recycleSelection) return applyFileAction(paths);
        if (background || mappedId) setMappedRefresh((n) => n + 1);
      })
      .catch((message) => setError(String(message)));
  }

  async function startTakeover() {
    setError('');
    try {
      await invoke('start_takeover');
      setActive(true);
    } catch (message) {
      setError(String(message));
    } finally {
      setTakeoverSettled(true);
    }
  }

  async function runControl({ id, label, confirm }, forUpdate = false) {
    if (controlRunning.current) return;
    controlRunning.current = true;
    setError('');
    setControlNotice('');
    setControlBusy(true);
    try {
      if (confirm) {
        if (!forUpdate && !await invoke('confirm_control_action', { action: id })) return;
        if (!await flushUserData()) throw '有修改尚未保存，请检查便笺后重试。';
      }
      if (id === 'reset_takeover' && winrust) {
        // Restoring and hiding the native icons again must happen behind an empty surface.
        setResettingTakeover(true);
        await invoke('set_panel_regions', { panels: [] });
      }
      await invoke('control_action', { action: id });
      if (id === 'reset_takeover') {
        setActive(true);
        setControlNotice('接管已重置');
      }
    } catch (message) {
      if (id === 'reset_takeover') setActive(false);
      setError(`${label}：${message}`);
    } finally {
      setResettingTakeover(false);
      controlRunning.current = false;
      setControlBusy(false);
    }
  }

  const movingPanel = moving?.members?.[0];
  const { raw, positions, guides, valid } = movingPanel ? dragPlacement(moving.members, moving.dx, moving.dy, moving.resize,
    moving.resize ? areaFor(movingPanel) : placementAreaAt(...moving.point)) : {};
  const guided = Boolean(guides?.length);
  const shownPositions = new Map(moving?.members?.map((panel, index) => [panel.id, (guided ? positions : raw)[index]]));
  const placementPreview = !guided && !moving?.combine && positions?.map((position, index) => (position !== raw[index] || !valid) &&
    <div key={moving.members[index].id} className="placement-preview" aria-hidden="true" data-valid={valid} data-outline={winrust && !editingLayout || undefined} style={panelRect(position)} />);
  const wallpaperFrame = wallpaper?.frame?.map((n, i) => n / bounds.scale + (i === 0 ? primary.x : i === 1 ? primary.y : 0));
  const wallpaperLayers = wallpaper?.image && (wallpaper.revision && screenData?.length
    // WinRust center-crops its shared wallpaper bitmap separately to each full monitor.
    ? wallpaperRects(screenData, bounds.scale).filter(({ id }) => id === previewArea.id).map((rect) => <img key={rect.id} className="layout-wallpaper" alt="" draggable={false}
        src={wallpaper.image} style={{ ...panelRect(rect), objectFit: 'cover' }} />)
    : wallpaperFrame && (winrust && wallpaper.mode === 'cover'
      ? <img className="layout-wallpaper" alt="" draggable={false} src={wallpaper.image} style={{ left: wallpaperFrame[0], top: wallpaperFrame[1], width: wallpaperFrame[2], height: wallpaperFrame[3], objectFit: 'cover' }} />
      : <div className="layout-wallpaper" aria-hidden="true" data-mode={wallpaper.mode} style={{ left: wallpaperFrame[0], top: wallpaperFrame[1], width: wallpaperFrame[2], height: wallpaperFrame[3], backgroundImage: `image-set(url("${wallpaper.image}") ${bounds.scale}x)` }} />));
  const adding = moving?.add && sourcePanels.length < LIMIT ? placePanel(moving.point, moving.add) : null;
  const renderDesktop = () => <>
      {marquee && <div className="selection-marquee" aria-hidden="true" data-outline={winrust && marquee.desktop || undefined} style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }} />}
      <div className="file-insert-marker" ref={fileMarker} aria-hidden="true" hidden />
      <div className="item-list file-drag-ghost" ref={fileGhost} aria-hidden="true" inert hidden />
      {placementPreview}
      {moving?.tab?.position && <div className="placement-preview" aria-hidden="true" data-outline={winrust || undefined} style={panelRect(moving.tab.position)} />}
      {moving?.tab?.marker && <div className="file-insert-marker" aria-hidden="true" style={moving.tab.marker} />}
      <div className="item-list desktop-layer" data-view="desktop" role="group" aria-label="桌面项目">
        {tiles.map((tile) => {
          const { path } = tile;
          const raw = fileName(path);
          const name = desktopNames.get(path.toLowerCase()) || (desktopData.winrust && !metadata.get(path)?.directory
            ? raw.replace(/(.+)\.(?:lnk|url|pif)$/i, '$1') : raw);
          const [icon] = itemKind(fileName(path), metadata.get(path));
          return <button key={path} className="desktop-tile file-row" data-winrust={desktopData.winrust || undefined} data-path={path} style={{ ...panelRect(tile),
            '--desktop-icon-size': `${desktopIconSize}px`, ...(desktopData.winrust && { '--desktop-label-width': `${Math.max(24, Math.max(desktopIconSize + 26, tile.width - 10) - 8)}px` }) }}
            type="button" {...filePathHint(name, path)} aria-pressed={!selection.mappedId && selection.paths.has(path)}
            onPointerDown={(e) => begin(e, { path })}
            onClick={(e) => { if (!skipClick.current || e.detail === 0) setSelection((previous) => clickSelection(previous.mappedId ? emptySelection : previous, path, desktopOrder, e)); }}
            {...fileOpenHandlers(path)}
            onContextMenu={(e) => openFileMenu(e, path)}>
            <span className={`desktop-face${dragged?.size === 1 && dragged.has(path) ? ' opacity-50' : ''}`}><FileIcon path={path} kind={icon} scale={bounds.scale} iconSize={desktopIconSize} />
              <span className="desktop-name">{name}</span></span>
          </button>;
        })}
      </div>
      {status && <p className="desktop-status" role={saved.error || shapeError || error || scanError ? 'alert' : 'status'} style={panelRect(statusRect)}>{status}</p>}
  </>;
  const renderResizeHandles = (panel) => resizeHandles.map(([edge, label]) => <button key={edge} className="panel-resize" data-edge={edge} aria-label={`${panel.name}：从${label}调整大小`} {...desktopTooltip(!editingLayout && edge === 'se' ? '调整大小' : undefined)} tabIndex={edge === 'se' ? 0 : -1} type="button" onPointerDown={(e) => begin(e, { panel, resize: edge })} onKeyDown={(e) => adjustByKey(e, panel, edge)}>{!editingLayout && edge === 'se' && <Icon name="resize" />}</button>);
  function renderPanel(panel, sample = false) {
        if (isWidget(panel.kind)) {
          const isClock = panel.kind === 'clock';
          const isControl = panel.kind === 'control';
          const isNotes = panel.kind === 'notes';
          const isTodo = panel.kind === 'todo';
          const isCalendar = panel.kind === 'calendar';
          if (isNotes && !editingLayout && pinnedNotes.has(panel.id)) return null;
          const label = componentLabels[panel.kind];
          const shownPosition = !sample && shownPositions.get(panel.id);
          const dragging = !!shownPosition;
          const selected = editingLayout && layoutSelection.has(panel.id);
          const singleSelected = selected && selectedPanel === panel;
          return <section key={panel.id} className={`container-panel ${isNotes ? 'notes-card' : isControl ? 'control-panel-card' : isClock ? 'clock-card' : isTodo ? 'todo-card' : isCalendar ? 'calendar-card' : 'pomodoro-card'}`} aria-label={label} style={panelRect(shownPosition || panel)}
            data-dragging={dragging} data-layout-selected={selected || undefined} tabIndex={editingLayout ? 0 : undefined}
            onPointerDown={!editingLayout && !isNotes ? (e) => {
              if (!e.target.closest('button, input, textarea, select, [contenteditable="true"], .todo-row, .todo-picker, .panel-actions')) begin(e, { panel });
            } : editingLayout ? (e) => { if (!e.target.closest('button')) begin(e, { panel }); } : undefined}
            onKeyDown={editingLayout ? (e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); selectLayoutPanel(panel, e); }
              else adjustByKey(e, panel);
            } : undefined}>
            {isNotes ? <NotesCard id={panel.id} preview={editingLayout} sample={sample} Icon={Icon} onMove={editingLayout ? undefined : (event) => begin(event, { panel })} onPin={async () => {
              const { id, x, y, width, height } = panel;
              await invoke('set_note_card_pin', { id, rect: { x, y, width, height } });
              setPinnedNotes((current) => new Set([...current, id]));
            }} /> : isTodo ? <TodoCard preview={editingLayout} Icon={Icon} onPickerChange={sample ? undefined : setTodoPickerRect} todoStore={sample ? sampleTodos : todoStore} />
              : isCalendar ? <Suspense fallback={null}><CalendarCard panel={panel} preview={editingLayout} Icon={Icon} onToggle={trackMenu} todoStore={sample ? sampleTodos : todoStore} saveOptions={(calendar) => positionPanel(panel.id, { calendar })} /></Suspense>
              : isControl ? <ControlPanel preview={editingLayout} online={active} busy={controlBusy} Icon={Icon} onAction={(action) => {
              if (editingLayout || controlBusy || gesture.current) return;
              if (action.id === 'settings') openSettings();
              else if (action.id === 'layout') onDesktopEdit.current();
              else runControl(action);
            }} /> : isClock ? <ClockFace settings={clockSettings} weather={clockWeather} preview={editingLayout} onToggle={trackMenu} onSave={setClockSettings} />
              : <PomodoroFace timer={layout.panels.some(({ id }) => id === panel.id) ? pomodoro : initialTimer} act={actOnPomodoro} preview={editingLayout} Icon={Icon} />}
            {singleSelected && <button type="button" className="icon-control panel-ghost clock-remove" aria-label={`移除${label}`} {...desktopTooltip(`移除${label}`)} onClick={() => {
              setDraft(sourcePanels.filter((p) => p.id !== panel.id));
              setLayoutSelection(emptySelection.paths);
              setLayoutError('');
              requestAnimationFrame(() => addWidgetButtons.current[panel.kind]?.focus());
            }}><Icon name="close" /></button>}
            {(!editingLayout || singleSelected) && renderResizeHandles(panel)}
          </section>;
        }
        const actionsId = `panel-actions-${panel.id}`;
        const frameId = panel.frameId ?? panel.id;
        const stack = panel.frameId && boxStacks[frameId];
        const tabsId = `box-tabs-${frameId}`;
        const canShowDetails = panel.width >= detailsMinWidth;
        const view = panel.view === 'icons' ? 'icons' : panel.view === 'details' && canShowDetails ? 'details' : 'list';
        const columns = detailColumns.filter(([key]) => key === 'name' || !Array.isArray(panel.detailColumns) || panel.detailColumns.includes(key));
        const iconSize = iconChoices.find(([size]) => size === panel.iconSize)?.[0] ?? previousIconSizes[panel.iconSize] ?? 64;
        const listColumns = listChoices.find(([count]) => count === panel.listColumns)?.[0] ?? 0;
        const sort = {
          field: sortChoices.some(([key]) => key === panel.sort?.field) ? panel.sort.field : 'name',
          descending: panel.sort?.descending === true,
        };
        const mappedId = panel.kind === 'mapped' ? panel.id : undefined;
        const hasContextMenu = !editingLayout && (!mappedId || !!stack);
        const dissolve = (event, id = panel.id) => {
          event.currentTarget.parentElement.hidePopover();
          save(removePanel(layout, id));
        };
        const currentFolder = mappedFolder(panel);
        const inSubfolder = !!mappedId && currentFolder !== panel.folder;
        const folderState = mapped.get(currentFolder);
        const showFolderButtons = !!mappedId && !editingLayout;
        const showTitles = editingLayout || appearance.titles;
        const paths = sample ? [...sampleFiles] : byGroup.get(panel.id);
        const items = sort.field === 'manual' ? manualItems(paths, panel.manualOrder) : paths;
        if (sort.field !== 'manual') sortItems(items, metadata, sort);
        const selectedInLayout = editingLayout && layoutSelection.has(frameId);
        const shownPosition = !sample && shownPositions.get(panel.id);
        const dragging = !!shownPosition;
        const rect = panelRect(dragging && moving.resize ? shownPosition : panel);
        if (view === 'icons') rect['--icon-size'] = `${iconSize + 4}px`;
        if (view === 'list' && listColumns) {
          rect['--list-fill'] = 'auto-fill';
          rect['--list-track'] = `max(140px, calc((100% + 12px) / ${listColumns} - 12px))`;
        }
        if (view === 'details') rect['--detail-columns'] = columns.map(([, , width]) => width).join(' ');
        if (dragging && !moving.resize) {
          rect.transform = `translate3d(${shownPosition.x - panel.x}px, ${shownPosition.y - panel.y}px, 0)`;
        }
        const titleField = <input className="panel-title-field field block w-full text-center" aria-label="容器名称" defaultValue={panel.name} maxLength={32} autoFocus onFocus={(e) => e.currentTarget.select()} onBlur={(e) => finishTitleEdit(panel, e.currentTarget.value)} onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
          e.preventDefault();
          if (e.key === 'Escape') e.currentTarget.value = panel.name;
          e.currentTarget.blur();
        }} />;
        return (
          <section aria-label={mappedId ? `映射盒子：${panel.name}` : panel.name} className="container-panel flex flex-col gap-3 pt-2 pb-4" data-panel={panel.id} data-mapped={mappedId} data-view={view} data-dragging={dragging} data-joining={dragging && !!moving.combine} data-combine-over={moving?.combine === frameId} data-short={rect.height < 284} data-drop-over={over === panel.id} data-layout-selected={selectedInLayout || undefined} key={frameId} style={rect} tabIndex={!editingLayout ? -1 : undefined} onContextMenu={editingLayout ? undefined : (e) => openBoxContextMenu(e, panel)} onPointerDown={editingLayout ? (e) => {
            if (!e.target.closest('button')) begin(e, { panel });
          } : beginPanelMarquee}>
            <header className="panel-header -mb-1 grid shrink-0 items-center gap-2" data-tabbed={!!stack} data-folder-controls={showFolderButtons || undefined} onPointerDown={!editingLayout ? (e) => {
              if (!e.target.closest('button, input, .panel-actions')) begin(e, { panel });
            } : undefined}>
              {active && !editingLayout && <ViewMenu panel={panel} view={view} columns={columns} iconSize={iconSize} listColumns={listColumns} sort={sort} items={items} openMenus={openMenus} onToggle={trackMenu} save={(options) => positionPanel(panel.id, options)} />}
              {stack ? <div className="box-title-strip col-start-2 min-w-0">
                <div className="box-tabs" role={editingLayout ? undefined : 'tablist'} aria-label="组合盒子" data-box-title={editingLayout ? undefined : frameId}
                  onWheel={(e) => { if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY; }}>
                  {stack.tabs.map((id, index) => {
                    const name = panelsById.get(id).name;
                    const selected = id === panel.id;
                    return <div key={id} className="box-tab-slot">
                      {!editingLayout && editingTitle === id ? titleField : editingLayout ? <span className="box-tab" data-preview-selected={selected}>{name}</span>
                        : <button type="button" className="panel-title box-tab" role="tab" id={`box-tab-${id}`} aria-controls={tabsId} aria-selected={selected} tabIndex={selected ? 0 : -1}
                          data-box-tab={id} aria-label={name} {...desktopTooltip(`${name} · 拖动排序，拖出组合可拆分，双击改名`, '拖动排序，拖出组合可拆分，双击改名')}
                          onPointerDown={(e) => begin(e, { panel, tab: id })}
                          onClick={(e) => { if ((!skipClick.current || e.detail === 0) && !selected) changeStack(panel, { active: id }); }}
                          onDoubleClick={() => { if (!skipClick.current) setEditingTitle(id); }}
                          onKeyDown={(e) => {
                            const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: stack.tabs.length - 1 }[e.key];
                            if (next === undefined) return;
                            e.preventDefault();
                            const nextId = stack.tabs[(next + stack.tabs.length) % stack.tabs.length];
                            changeStack(panel, { active: nextId });
                            document.getElementById(`box-tab-${nextId}`)?.focus();
                          }}>{showTitles ? name : index + 1}</button>}
                    </div>;
                  })}
                </div>
                <button type="button" className="panel-title box-move" aria-label="移动整个组合" {...desktopTooltip('拖动移动整个组合')}
                  aria-pressed={editingLayout ? selectedInLayout : undefined} onClick={editingLayout ? (e) => { if (e.detail === 0) selectLayoutPanel(panel, e); } : undefined}
                  onPointerDown={(e) => begin(e, { panel })} onKeyDown={(e) => adjustByKey(e, panel)} />
              </div> : <div className="col-start-2 min-w-0">
              <h2 className="col-start-2 min-w-0 text-center text-base font-semibold">
                {editingLayout ? <button className="panel-title mx-auto block max-w-full truncate" aria-pressed={selectedInLayout} {...desktopTooltip(panel.folder ?? panel.name)} type="button" onPointerDown={(e) => begin(e, { panel })} onClick={(e) => { if (e.detail === 0) selectLayoutPanel(panel, e); }} onKeyDown={(e) => adjustByKey(e, panel)}>{panel.name}</button>
                  : editingTitle === panel.id ? titleField : <button tabIndex={showTitles ? -1 : 0} className={`panel-title mx-auto block truncate ${showTitles ? 'max-w-full' : 'w-full min-h-6'}`} data-box-title={panel.id} aria-label={panel.name} {...desktopTooltip(showTitles ? `${panel.name}${mappedId ? ` · ${panel.folder}` : ''} · 拖动移动，双击改名` : undefined, `${mappedId ? `${panel.folder} · ` : ''}拖动移动，双击改名`)} type="button" onPointerDown={(e) => begin(e, { panel, combine: true })} onDoubleClick={() => {
                  if (!skipClick.current) setEditingTitle(panel.id);
                }} onKeyDown={(e) => adjustByKey(e, panel)}>{showTitles && panel.name}</button>}
              </h2>
              </div>}
              {!editingLayout && <div className="panel-header-actions col-start-3 flex items-center">
              {showFolderButtons && <button type="button" className="icon-control panel-ghost" aria-label="在资源管理器中打开当前文件夹" {...desktopTooltip('在资源管理器中打开当前文件夹')} onClick={() => openItem(currentFolder)}><Icon name="folder" /></button>}
              <button type="button" className="icon-control panel-ghost" popoverTarget={actionsId} aria-label={`${panel.name}：盒子操作`} {...desktopTooltip('盒子操作')}><Icon name="actions" /></button>
              <div className="panel-actions" id={actionsId} popover="auto" role="group" aria-label={`${panel.name}的操作`} onToggle={trackMenu}>
                {active && <button type="button" onClick={(e) => {
                  e.currentTarget.parentElement.hidePopover();
                  createPanel();
                }}>新建盒子</button>}
                <button type="button" onClick={(e) => {
                  e.currentTarget.parentElement.hidePopover();
                  chooseMappedFolder();
                }}>新建映射盒子</button>
                <hr className="panel-menu-divider" />
                {!showTitles && <button type="button" onClick={(e) => {
                  e.currentTarget.parentElement.hidePopover();
                  setEditingTitle(panel.id);
                }}>重命名盒子</button>}
                {stack && <button type="button" onClick={(e) => {
                  e.currentTarget.parentElement.hidePopover();
                  detachTab(panel, panel.id, detachPosition(panel));
                }}>移出组合</button>}
                <button type="button" className="panel-action-danger" onClick={dissolve}>解散盒子</button>
              </div>
              </div>}
            </header>
            {hasContextMenu && <div className="panel-actions panel-context-menu" popover="auto" role="group" aria-label={`${panel.name}的右键菜单`} onToggle={trackMenu} onContextMenu={(e) => e.preventDefault()}>
              <button type="button" className="panel-action-danger" onClick={(e) => dissolve(e, e.currentTarget.parentElement.dataset.boxId)}>解散盒子</button>
            </div>}
            {showFolderButtons && inSubfolder && <MappedBreadcrumb trail={mappedTrails.get(panel.id)} onNavigate={(path, source) => navigateMapped(panel, path, source)} />}
            {!editingLayout && !items.length && (folderState?.unavailable
              ? inSubfolder ? <p className="truncate text-sm" role="status">无法读取此文件夹</p>
                : <button type="button" className="truncate text-left text-sm text-sky-100" onClick={() => relinkFolder(panel)}>映射文件夹不可用，重新定位</button>
              : mappedId && !folderState ? <p className="truncate text-sm" role="status">正在读取文件夹…</p>
                : <p className="truncate text-sm text-sky-100">{mappedId ? '拖入文件以存入文件夹' : '将项目拖到这里'}</p>)}
            <div key={JSON.stringify([panel.id, currentFolder])} className="panel-items min-h-0 flex-1 overflow-y-auto" inert={editingLayout}
              id={stack ? tabsId : undefined} role={stack && !editingLayout ? 'tabpanel' : undefined} aria-labelledby={stack && !editingLayout && editingTitle !== panel.id ? `box-tab-${panel.id}` : undefined}
              onScroll={(e) => e.currentTarget.toggleAttribute('data-scrolling', true)}
              onScrollEnd={(e) => e.currentTarget.removeAttribute('data-scrolling')}>
              {view === 'details' && items.length > 0 && <div className="detail-heading text-xs" role="group" aria-label="项目排序">
                {columns.map(([field, label]) => {
                  const current = sort.field === field;
                  return <button key={field} type="button" aria-pressed={current} aria-label={current ? `${label}：当前${sort.descending ? '降序' : '升序'}` : `${label}：排序`} onClick={() => positionPanel(panel.id, { sort: { field, descending: current && !sort.descending } })}>
                    {label}{current && <span aria-hidden="true">{sort.descending ? '↓' : '↑'}</span>}
                  </button>;
                })}
              </div>}
              <ul className="item-list" data-view={view} aria-label={`${panel.name}的项目`}>
                {items.map((path) => {
                  const filename = fileName(path);
                  const item = sample && path === sampleFiles[0] ? { directory: true } : metadata.get(path);
                  const [icon, kind] = itemKind(filename, item);
                  const name = !item?.directory && filename.length > 4 ? filename.replace(/\.lnk$/i, '') : filename;
                  const selected = selection.mappedId === mappedId && selection.paths.has(path);
                  return <li key={path} data-path={path}>
                    <button className="file-row item-button w-full text-sm" type="button" {...(!editingLayout && filePathHint(name, path))} aria-pressed={selected} onContextMenu={(e) => openFileMenu(e, path)} onPointerDown={(e) => begin(e, { path, mappedId })} onClick={(e) => {
                      if (active && (!skipClick.current || e.detail === 0)) setSelection((previous) => ({
                        ...clickSelection(previous.mappedId === mappedId ? previous : emptySelection, path, items, e), mappedId,
                      }));
                    }} {...fileOpenHandlers(path, mappedId ? panel : undefined)}>
                      <span className={`item-label${dragged?.size === 1 && dragged.has(path) ? ' opacity-50' : ''}`}>{sample ? <Icon name={icon} /> : <FileIcon path={path} kind={icon} scale={bounds.scale} iconSize={view === 'icons' ? iconSize + 4 : 16} />}<span className="item-name">{name}</span></span>
                      {view === 'details' && columns.slice(1).map(([key]) => <span className="item-meta" key={key}>{key === 'type' ? kind : key === 'size' ? formatSize(item?.size) : item?.modified == null ? '—' : displayDate.format(item.modified)}</span>)}
                    </button>
                  </li>;
                })}
              </ul>
            </div>
            {active && (!editingLayout || selectedPanel === panel) && renderResizeHandles(panel)}
          </section>
        );
  }
  const boxes = previewPanels.map((panel) => renderPanel(panel));
  return (
    <main ref={workbenchElement} tabIndex={-1} className="workbench" data-winrust={winrust || undefined} data-file-dragging={!!dragged} onPointerDownCapture={(e) => {
      if (e.button === 0 && !gesture.current) skipClick.current = false;
    }} onPointerMove={pointerMove} onPointerUp={finish} onPointerCancel={(e) => finish(e, true)} onLostPointerCapture={(e) => finish(e, true)} onClick={(e) => {
      if (!editingLayout && !modalOpen && !skipClick.current && !e.ctrlKey && !e.shiftKey && !e.target.closest('button, input, .panel-actions')) {
        e.target.closest('.container-panel')?.focus({ preventScroll: true });
        setSelection(emptySelection);
      }
    }} onKeyDown={(e) => {
      if (e.key !== 'Escape' || modalOpen) return;
      if (gesture.current?.started) {
        e.preventDefault();
        finish(null, true);
      } else if (editingLayout) {
        e.preventDefault();
        closeLayout(false);
      } else if (desktopMarquee.current?.started) {
        e.preventDefault();
        setSelection(desktopMarquee.current.previous);
        desktopMarquee.current = null;
        setMarquee(null);
      }
    }}>
      {fileRename && <input ref={renameInput} className="file-name-field" data-centered={fileRename.centered} data-desktop={fileRename.row.matches('.desktop-tile')}
        aria-label={fileRename.paths.length === 1 ? '文件名' : `批量重命名 ${fileRename.paths.length} 项：共同名称`}
        maxLength={255} readOnly={fileBusy} defaultValue={fileRename.initialName}
        onBlur={() => { if (!fileBusy) setFileRename(null); }} onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229 || !['Enter', 'Escape'].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          if (fileBusy || e.repeat) return;
          if (e.key === 'Escape') {
            setFileRename(null);
            fileRename.row.focus({ preventScroll: true });
          } else if (e.currentTarget.value.trim()) applyFileAction(fileRename.paths, e.currentTarget.value);
          else setError('文件名不能为空。');
        }} />}
      {editingLayout ? <div className="layout-editor" style={{ position: 'absolute', ...panelRect(editorArea) }} aria-labelledby="layout-title">
        <header className="layout-toolbar">
          <h1 id="layout-title">自定义布局</h1>
          <div className="layout-actions">
            <button className="control" autoFocus type="button" onClick={() => closeLayout(false)}>取消</button>
            <button className="control layout-apply" type="button" onClick={() => closeLayout(true)}>应用</button>
          </div>
        </header>
        <aside className="layout-library" aria-labelledby="layout-library-title">
          <h2 id="layout-library-title">组件</h2>
          <div className="layout-catalog">
            {Object.entries(componentLabels).map(([kind, label]) => {
              const added = isWidget(kind) && hasWidget(kind);
              const { width, height } = defaultPanelSize(kind);
              return <div key={kind} className="layout-component">
                <div className="layout-component-frame" aria-hidden="true" inert style={{ '--preview-width': `${width}px`, '--preview-height': `${height}px`, '--preview-ratio': height / width }}>
                  {renderPanel({ id: `catalog-${kind}`, name: label, kind, width, height, x: 0, y: 0 }, true)}
                </div>
                <button ref={isWidget(kind) ? (node) => { addWidgetButtons.current[kind] = node; } : undefined} className="layout-component-add" type="button" aria-label={added ? `已添加${label}` : `添加${label}`} disabled={sourcePanels.length >= LIMIT || added} onPointerDown={(e) => begin(e, { add: kind })} onClick={(e) => {
                  if (!skipClick.current || e.detail === 0) createPanel(undefined, kind);
                }}><span>{label}</span>{added ? <small>已添加</small> : <Icon name="add" />}</button>
              </div>;
            })}
          </div>
        </aside>
        <section className="layout-workspace" aria-labelledby="layout-preview-title">
          <header className="layout-preview-header">
            <div className="layout-preview-heading">
              <h2 id="layout-preview-title">桌面预览</h2>
              {hasTaskbar && <p className="layout-taskbar-key">深色边带为任务栏保留区</p>}
            </div>
            <p className="layout-taskbar-key">拖动空白处框选，或按住 Ctrl 点选组件</p>
            <span className="sr-only" role="status">已选 {selectedPanels.length} 个组件</span>
            {screens.length > 1 && <div className="layout-screen-list" role="group" aria-label="选择显示器">
              {screens.map((area, index) => <button key={area.id} className="control layout-screen" type="button" aria-pressed={area === previewArea} onClick={() => switchPreview(area)}>
                {index + 1} 号屏{area === primary ? ' · 主屏' : ''}
              </button>)}
            </div>}
            {screens.length > 1 && <div className="layout-screen-list" role="group" aria-label={selectedPanel ? `移动 ${selectedPanel.name}` : '选中单个组件后可移到其他屏'}>
              {screens.map((area, index) => area !== previewArea && <button key={area.id} className="control layout-screen" type="button" disabled={!selectedPanel} onClick={() => moveToScreen(selectedPanel, area, index + 1)}>移到 {index + 1} 号屏</button>)}
            </div>}
            <p className="layout-message" role="status">{layoutError || shapeError || (panels.length < frames.length ? '部分组件放不下，原布局仍已保留。' : '')}</p>
          </header>
          <div className="layout-preview-area">
            <div className="layout-preview-space" ref={editorSpace}>
              <div className="layout-stage" ref={editorStage} style={{ width: previewFrame.width * previewScale, height: previewFrame.height * previewScale, backgroundColor: wallpaper?.color }} onPointerDown={beginLayoutMarquee}>
                <div className="layout-canvas" style={{ left: -previewFrame.x * previewScale, top: -previewFrame.y * previewScale,
                  width: bounds.width, height: bounds.height, transform: `scale(${previewScale})`, '--layout-inverse-scale': 1 / previewScale }}>
                  {wallpaperLayers}
                  {boxes}
                  {placementPreview}
                  {guides?.map(({ axis, at, from, to }) => <div key={axis} className="layout-guide" data-axis={axis} aria-hidden="true" style={axis === 'x'
                    ? { left: at, top: from, height: to - from }
                    : { left: from, top: at, width: to - from }} />)}
                  {adding && <div className="placement-preview" aria-hidden="true" data-valid={fitsArea(adding, panels)} style={panelRect(adding)} />}
                </div>
                {hasTaskbar && <div className="layout-taskbar" aria-hidden="true" style={{ borderWidth: taskbarInsets.map((size) => `${size * previewScale}px`).join(' ') }} />}
                {marquee?.layout && <div className="selection-marquee" aria-hidden="true" style={{ left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height }} />}
                {!previewPanels.length && !adding && <p className="layout-empty"><span>将组件拖到这里</span></p>}
              </div>
            </div>
          </div>
        </section>
      </div> : <div hidden={hideDesktopContents}>{renderDesktop()}{boxes}</div>}
    </main>
  );
}

async function flushUserData() {
  if (!await storage.flush()) return false;
  const remaining = new Set(await invoke('pinned_note_cards'));
  if (!remaining.size) return true;
  const token = crypto.randomUUID();
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const stop = await listen('portable-note-flushed', ({ payload }) => {
    if (payload.token !== token || !remaining.delete(payload.id)) return;
    if (!payload.saved || !remaining.size) finish(payload.saved);
  });
  const timeout = setTimeout(() => finish(false), 3000);
  try {
    await Promise.all([...remaining].map((id) => emitTo(`note-card-${id}`, 'portable-flush-note', token)));
    return await done;
  } finally { clearTimeout(timeout); stop(); }
}

function FloatingNote({ id, window }) {
  useWorkbenchPreferences();
  return <NotesCard id={id} Icon={Icon} floating
    onPin={() => invoke('set_note_card_pin', { id })}
    onMove={() => window.startDragging().catch(console.error)}
    onResize={(event) => { if (event.button === 0) window.startResizeDragging('SouthEast').catch(console.error); }} />;
}

const noteWindow = isTauri() ? getCurrentWindow() : null;
const floatingId = noteWindow?.label.startsWith('note-card-') ? noteWindow.label.slice('note-card-'.length) : null;
if (noteWindow?.label === 'main' || floatingId) startDesktopTooltips();
const root = createRoot(document.getElementById('root'));
async function start() {
  if (noteWindow?.label.startsWith('control-confirm-')) {
    root.render(<ControlConfirmation actionId={noteWindow.label.slice('control-confirm-'.length)} />);
    return;
  }
  let saved;
  if (noteWindow) {
    const roots = await storage.load();
    if (noteWindow.label === 'settings') {
      const { default: Settings } = await import('./settings.jsx');
      root.render(<Settings />);
      return;
    }
    if (floatingId) {
      await listen('portable-flush-note', async ({ payload }) => {
        const saved = await storage.flush().catch(() => false);
        await emitTo('main', 'portable-note-flushed', { token: payload, id: floatingId, saved }).catch(() => {});
      });
    } else {
      let layout;
      try { layout = loadLayout(storage); }
      catch { saved = { layout: defaultLayout(), error: '无法读取已保存的布局，未覆盖原记录。' }; }
      if (layout) {
        const updated = relocateLayout(layout, roots);
        if (updated !== layout) await storeLayout(storage, updated);
        saved = { layout: updated, error: '' };
      }
    }
  }
  root.render(floatingId ? <FloatingNote id={floatingId} window={noteWindow} /> : noteWindow ? <Workbench saved={saved} /> : (
  <main className="grid min-h-full place-items-center bg-slate-900 px-6 text-center text-sm">
    <p>请双击 <strong>build-and-run.cmd</strong> 打开万象工作台桌面版。</p>
  </main>
  ));
}
start().catch(async () => {
  if (noteWindow?.label === 'main') await invoke('set_panel_regions', { panels: [[0, 0, Math.min(520, innerWidth), 96]] }).catch(() => {});
  root.render(<p className="desktop-status" role="alert" style={{ margin: 0, top: 0, left: 0 }}>无法读取应用目录中的数据，原记录未覆盖。请退出并检查 data 目录后重试。</p>);
});
