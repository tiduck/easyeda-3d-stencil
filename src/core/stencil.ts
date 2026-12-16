// 打印姿态：钢网片平贴热床，围框朝上长，不用支撑。
// 贴床的光面是刮锡膏那面，用的时候整个翻过来扣在板上，
// 所以顶层要左右镜像；底层不用，Gerber 底层本来就是从顶面透视看的
import type { Bounds, Path, Paths } from './geom';
import type { Strip } from './strips';
import { bounds, circle, clean, difference, intersection, islands, mirrorX, offset, pathArea, rect, SCALE, toUnits, translate, union } from './geom';
import { mergeFineRows } from './strips';

export type FrameMode = 'full' | 'corners' | 'none';
export type Side = 'top' | 'bottom';
// 3D 打印整个钢网 / 激光切一张平片 / 给外面做的钢网打个架子
export type Method = 'print' | 'laser' | 'jig';
// 钢网片怎么在架子里定位：图形居中 / 按实测边距 / 留余量目视对好再贴胶带
export type SheetAlign = 'center' | 'measure' | 'free';

export interface StencilParams {
	method: Method;
	side: Side;
	thickness: number;
	boardThickness: number;
	// 围框比板子矮多少（mm），保证钢网片能压实在板面上
	frameDrop: number;
	clearance: number;
	frameWidth: number;
	frameMode: FrameMode;
	cornerLength: number;
	notches: boolean;
	notchWidth: number;
	// 围框内角加避让圆，防止 FDM 内角堆料顶住板角
	cornerRelief: boolean;
	compensation: number;
	// 孔间筋不够一条线宽时，两边的孔各让一点
	keepWebs: boolean;
	// 喷嘴打不出的细间距整排脚，并成一条窄缝
	mergeRows: boolean;
	// 合并后的锡量占原来开孔的比例
	stripPaste: number;
	nozzle: number;
	// 下面是钢网架用的：钢网片尺寸（0 = 按板子自动）和厚度
	sheetWidth: number;
	sheetHeight: number;
	sheetThickness: number;
	sheetAlign: SheetAlign;
	// 实测：从刷锡那面看，钢网左边缘到最左开孔、下边缘到最下开孔的距离
	sheetLeft: number;
	sheetBottom: number;
	// 另一面已经贴了件，凹槽底要挖空
	secondSide: boolean;
	// 不开孔的焊盘，id 是锡膏开孔质心的 µm 坐标
	excluded: string[];
	// 单独缩放的焊盘：id → 方向和缩放量（mm，正数加大负数缩小），图上点选设置。
	// X/Y 是板子坐标系的绝对方向，不跟随焊盘自身的旋转
	padScales: Record<string, { axis: 'all' | 'x' | 'y'; delta: number }>;
}

export const DEFAULT_PARAMS: StencilParams = {
	method: 'print',
	side: 'top',
	thickness: 0.2,
	boardThickness: 1.6,
	frameDrop: 0.2,
	clearance: 0.15,
	frameWidth: 4,
	frameMode: 'full',
	cornerLength: 12,
	notches: true,
	notchWidth: 14,
	cornerRelief: true,
	compensation: 0,
	keepWebs: true,
	mergeRows: false,
	stripPaste: 0.6,
	nozzle: 0.4,
	sheetWidth: 0,
	sheetHeight: 0,
	sheetThickness: 0.12,
	sheetAlign: 'center',
	sheetLeft: 0,
	sheetBottom: 0,
	secondSide: false,
	excluded: [],
	padScales: {},
};

export interface StencilRegion {
	paths: Paths;
	height: number;
}

export interface WebFix {
	// 缩了几个孔
	count: number;
	// 单边最多缩了多少（mm）
	maxShrink: number;
}

export interface StencilModel {
	regions: StencilRegion[];
	board: Paths;
	cavity: Paths;
	plate: Paths;
	frame: Paths;
	apertures: Paths;
	// 每个开孔岛对应的焊盘 id（跟 islands(apertures) 顺序一致），图上点选排除用
	apertureIds: string[];
	// 每个锡膏焊盘的中心（钢网坐标系）和 id，含被排除的，3D 视图点选用
	padIds: string[];
	padCenters: Array<{ x: number; y: number }>;
	webFix: WebFix;
	// 可以合并成条的整排脚；mergeRows 打开时就是已经合并的
	strips: Strip[];
	frameHeight: number;
	mirrored: boolean;
	shift: { x: number; y: number };
	bounds: Bounds;
}

const MIN_APERTURE_AREA = 0.002;

export function buildStencil(board: Paths, paste: Paths, params: StencilParams): StencilModel {
	const mirrored = params.side === 'top';
	let boardPaths = union(board);
	// 每个锡膏焊盘按质心编个稳定 id：同一块板不管改什么参数 id 都不变，排除列表才记得住。
	// 排除的直接从源头丢掉，后面的合并、保筋都按剩下的孔算
	const pads = paste.map((path) => {
		const c = pathCentroid(path);
		return { path, x: c.x, y: c.y, id: `${Math.round(c.x)}_${Math.round(c.y)}` };
	});
	const drop = new Set(params.excluded ?? []);
	// 单独缩放的焊盘在并起来之前先调整：四边各 offset，X/Y 向只沿那一轴按中心拉伸。
	// 这一步在跟板框求交之前，加大了也不会越过板边
	const scales = params.padScales ?? {};
	let pastePaths: Paths = [];
	for (const pad of pads) {
		if (drop.has(pad.id)) {
			continue;
		}
		const scale = scales[pad.id];
		if (!scale || !scale.delta) {
			pastePaths.push(pad.path);
		}
		else if (scale.axis === 'all') {
			pastePaths.push(...offset([pad.path], scale.delta, 'miter'));
		}
		else {
			pastePaths.push(...stretchAxis([pad.path], scale.axis, scale.delta));
		}
	}
	if (mirrored) {
		boardPaths = mirrorX(boardPaths);
		pastePaths = mirrorX(pastePaths);
	}

	const hasFrame = params.frameMode !== 'none';
	const frameHeight = hasFrame ? Math.max(0, params.boardThickness - params.frameDrop) : 0;
	const cavityRaw = offset(boardPaths, Math.max(0, params.clearance), 'miter');
	const plateRaw = clean(offset(cavityRaw, Math.max(0.5, params.frameWidth), 'round'));

	const box = bounds(plateRaw) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
	const shift = { x: -Math.round((box.minX + box.maxX) / 2), y: -Math.round((box.minY + box.maxY) / 2) };
	boardPaths = translate(boardPaths, shift.x, shift.y);
	const cavity = translate(cavityRaw, shift.x, shift.y);
	const plate = translate(plateRaw, shift.x, shift.y);
	const plateBounds = bounds(plate) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };

	// 焊盘中心跟着镜像、居中挪到钢网坐标系，切割图和 3D 视图点选时按这个对
	const padIds = pads.map(pad => pad.id);
	const padCenters = pads.map(pad => ({ x: (mirrored ? -pad.x : pad.x) + shift.x, y: pad.y + shift.y }));

	let apertures = union(translate(pastePaths, shift.x, shift.y));
	if (params.compensation !== 0) {
		apertures = offset(apertures, params.compensation, 'miter');
	}
	apertures = clean(intersection(apertures, boardPaths)).filter(p => Math.abs(pathArea(p)) >= MIN_APERTURE_AREA);

	const minPitch = nozzlePreset(params.nozzle).minPitch;
	const rows = mergeFineRows(apertures, minPitch, params.nozzle * 0.75, params.stripPaste, params.mergeRows);
	apertures = rows.apertures;

	let webFix: WebFix = { count: 0, maxShrink: 0 };
	if (params.keepWebs) {
		const widened = widenWebs(apertures, params.nozzle);
		apertures = widened.apertures;
		webFix = widened.fix;
	}

	let frame: Paths = [];
	if (hasFrame && frameHeight > 0) {
		frame = difference(plate, cavity);
		if (params.frameMode === 'corners') {
			frame = intersection(frame, cornerBlocks(plateBounds, params));
		}
		const cuts: Paths = [];
		if (params.notches && params.frameMode === 'full') {
			cuts.push(...notchCuts(plateBounds, params));
		}
		if (params.cornerRelief) {
			cuts.push(...reliefCuts(boardPaths, params));
		}
		if (cuts.length) {
			frame = difference(frame, union(cuts));
		}
		frame = clean(frame);
	}

	const body = difference(plate, apertures);
	const sheet = frame.length ? clean(difference(body, frame)) : clean(body);

	const regions: StencilRegion[] = [{ paths: sheet, height: params.thickness }];
	if (frame.length) {
		regions.push({ paths: frame, height: params.thickness + frameHeight });
	}

	// 开孔岛对回焊盘 id，图上点选排除用；对不上的（比如合并成条的）按自己质心编
	const apertureIds = islands(apertures).map(({ outer }) => {
		const c = pathCentroid(outer);
		let best = -1;
		let bestD = (1.5 * SCALE) ** 2;
		for (let i = 0; i < padCenters.length; i++) {
			const d = (padCenters[i].x - c.x) ** 2 + (padCenters[i].y - c.y) ** 2;
			if (d < bestD) {
				bestD = d;
				best = i;
			}
		}
		return best < 0 ? `${Math.round(c.x)}_${Math.round(c.y)}` : padIds[best];
	});

	return { regions, board: boardPaths, cavity, plate, frame, apertures, apertureIds, padIds, padCenters, webFix, strips: rows.strips, frameHeight, mirrored, shift, bounds: plateBounds };
}

// 焊盘的稳定 id：锡膏多边形质心取整到 µm，板子不变它就不变，跟钢网参数无关
export function padId(path: Path): string {
	const c = pathCentroid(path);
	return `${Math.round(c.x)}_${Math.round(c.y)}`;
}

// 多边形质心；退化成线或点时面积没意义，退回包围盒中心
function pathCentroid(path: Path): { x: number; y: number } {
	let twice = 0;
	let sx = 0;
	let sy = 0;
	for (let i = 0; i < path.length; i++) {
		const p = path[i];
		const q = path[(i + 1) % path.length];
		const cross = p.X * q.Y - q.X * p.Y;
		twice += cross;
		sx += (p.X + q.X) * cross;
		sy += (p.Y + q.Y) * cross;
	}
	if (Math.abs(twice) < 1e-6) {
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const p of path) {
			minX = Math.min(minX, p.X);
			minY = Math.min(minY, p.Y);
			maxX = Math.max(maxX, p.X);
			maxY = Math.max(maxY, p.Y);
		}
		return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
	}
	return { x: sx / (3 * twice), y: sy / (3 * twice) };
}

// X/Y 向单独缩放：凸多边形按所选方向整体推边——四边形挑最接近方向的一对对边平移，
// 其他凸形（圆角、腰圆、整圆）每条边按法线在方向上的分量加权平移，弧面跟着比例走不出尖角。
// 形状和旋转角都不变，斜焊盘不会被拉歪；凹多边形退回按外接盒中心拉伸；缩没了就丢弃
function stretchAxis(paths: Paths, axis: 'x' | 'y', deltaMm: number): Paths {
	const delta = deltaMm * SCALE;
	const out: Paths = [];
	for (const path of paths) {
		const shifted = shiftEdges(path, axis, delta);
		if (shifted) {
			if (shifted.length) {
				out.push(shifted);
			}
			continue;
		}
		const box = bounds([path])!;
		const size = axis === 'x' ? box.maxX - box.minX : box.maxY - box.minY;
		const grown = size + deltaMm * 2 * SCALE;
		if (size <= 0 || grown <= 0) {
			continue;
		}
		const k = grown / size;
		if (axis === 'x') {
			const c = (box.minX + box.maxX) / 2;
			out.push(path.map(p => ({ X: Math.round(c + (p.X - c) * k), Y: p.Y })));
		}
		else {
			const c = (box.minY + box.maxY) / 2;
			out.push(path.map(p => ({ X: p.X, Y: Math.round(c + (p.Y - c) * k) })));
		}
	}
	return out;
}

// 去掉重复点和共线点（矩形焊盘可能带中点），不是凸形返回空
function simplifyConvex(path: Path): Path | undefined {
	const pts: Path = [];
	for (const p of path) {
		const last = pts[pts.length - 1];
		if (!last || last.X !== p.X || last.Y !== p.Y) {
			pts.push(p);
		}
	}
	while (pts.length >= 2 && pts[0].X === pts[pts.length - 1].X && pts[0].Y === pts[pts.length - 1].Y) {
		pts.pop();
	}
	const n = pts.length;
	if (n < 3) {
		return undefined;
	}
	// 整数坐标下叉积为零就是严格共线，弧的弦转角不为零会保留
	const merged: Path = [];
	for (let i = 0; i < n; i++) {
		const a = pts[(i + n - 1) % n];
		const b = pts[i];
		const c = pts[(i + 1) % n];
		const cross = (b.X - a.X) * (c.Y - b.Y) - (b.Y - a.Y) * (c.X - b.X);
		if (!merged.length || cross !== 0) {
			merged.push(b);
		}
	}
	return merged.length >= 3 ? merged : undefined;
}

// 凸多边形沿指定方向整体推边，每条边沿自己的法线平移，顶点按相邻边线的交点重算，
// 旋转角不变。返回 undefined 表示推不了（凹的/退化，调用方退回拉伸），空数组 = 缩没了
function shiftEdges(path: Path, axis: 'x' | 'y', delta: number): Path | undefined {
	const base = simplifyConvex(path);
	if (!base) {
		return undefined;
	}
	const ccw = pathArea(base) > 0 ? base : [...base].reverse();
	const n = ccw.length;
	for (let i = 0; i < n; i++) {
		const a = ccw[(i + n - 1) % n];
		const b = ccw[i];
		const c = ccw[(i + 1) % n];
		if ((b.X - a.X) * (c.Y - b.Y) - (b.Y - a.Y) * (c.X - b.X) <= 0) {
			return undefined;
		}
	}
	const ax = axis === 'x' ? 1 : 0;
	const edges = ccw.map((p, i) => {
		const q = ccw[(i + 1) % n];
		const dx = q.X - p.X;
		const dy = q.Y - p.Y;
		const len = Math.hypot(dx, dy);
		return { p, nx: dy / len, ny: -dx / len };
	});
	// 选一对正对所选方向的边：先找每条边法线最相反的那条凑成对，
	// 挑方向最正对的一对；正好 45° 分不出时定死 X 向管窄的一对、Y 向管宽的一对
	const opp: number[] = Array.from({ length: n }, () => -1);
	for (let i = 0; i < n; i++) {
		let best = -0.9;
		for (let j = 0; j < n; j++) {
			const dot = edges[i].nx * edges[j].nx + edges[i].ny * edges[j].ny;
			if (dot < best) {
				best = dot;
				opp[i] = j;
			}
		}
	}
	const pairs: Array<[number, number]> = [];
	for (let i = 0; i < n; i++) {
		if (opp[i] > i && opp[opp[i]] === i) {
			pairs.push([i, opp[i]]);
		}
	}
	if (!pairs.length) {
		return undefined;
	}
	const sepOf = (pair: [number, number]): number => Math.abs(edges[pair[0]].nx * (edges[pair[1]].p.X - edges[pair[0]].p.X) + edges[pair[0]].ny * (edges[pair[1]].p.Y - edges[pair[0]].p.Y));
	const scoreOf = (pair: [number, number]): number => Math.abs(edges[pair[0]].nx * ax + edges[pair[0]].ny * (1 - ax));
	let first = pairs[0];
	for (const pair of pairs) {
		if (scoreOf(pair) > scoreOf(first) + 1e-6) {
			first = pair;
		}
	}
	const tied = pairs.filter(pair => Math.abs(scoreOf(pair) - scoreOf(first)) <= 1e-6);
	if (tied.length > 1) {
		tied.sort((a, b) => sepOf(a) - sepOf(b));
		first = axis === 'x' ? tied[0] : tied[tied.length - 1];
	}
	if (sepOf(first) + 2 * delta < 1) {
		return [];
	}
	// 所有边只向外推：按跟选中方向的贴合度加权（垂直的边不动），
	// 四边形退化时正好等价于只推那一对对边
	const px = edges[first[0]].nx;
	const py = edges[first[0]].ny;
	const shifts: number[] = edges.map(e => Math.round(delta * Math.abs(e.nx * px + e.ny * py)));
	const lines = edges.map((e, i) => ({ nx: e.nx, ny: e.ny, c: e.nx * e.p.X + e.ny * e.p.Y + shifts[i] }));
	const result: Path = [];
	for (let i = 0; i < n; i++) {
		const a = lines[(i + n - 1) % n];
		const b = lines[i];
		const det = a.nx * b.ny - a.ny * b.nx;
		if (Math.abs(det) < 1e-9) {
			return undefined;
		}
		result.push({ X: Math.round((a.c * b.ny - b.c * a.ny) / det), Y: Math.round((a.nx * b.c - b.nx * a.c) / det) });
	}
	// 塌缩检查用 µm²（pathArea 是 mm²，小于 0.01mm² 才算缩没了）
	if (pathArea(result) * SCALE * SCALE <= 100) {
		return [];
	}
	return pathArea(path) > 0 ? result : result.reverse();
}

// 相邻两个孔之间的筋窄于 minWeb 时，把筋两侧的孔各削掉一半差值，让筋刚好够一条线宽。
// 比如筋 0.15、喷嘴 0.2，两边各缩 0.025。
// 直接按每一对孔的真实间距算，不去猜筋的形状：圆角焊盘一整排的缝会连成一片，那样估出来的宽度不靠谱
function widenWebs(apertures: Paths, minWeb: number): { apertures: Paths; fix: WebFix } {
	const reach = toUnits(minWeb);
	const parts = islands(apertures).map((island) => {
		const paths = [island.outer, ...island.holes];
		return { paths, box: bounds(paths)!, cuts: [] as Paths };
	});
	const pairs: Array<[number, number]> = [];
	let maxShrink = 0;
	for (let i = 0; i < parts.length; i++) {
		const a = parts[i];
		for (let j = i + 1; j < parts.length; j++) {
			const b = parts[j];
			if (b.box.minX - a.box.maxX >= reach || a.box.minX - b.box.maxX >= reach || b.box.minY - a.box.maxY >= reach || a.box.minY - b.box.maxY >= reach) {
				continue;
			}
			const gap = gapBetween(a.paths[0], b.paths[0]);
			const shrink = (minWeb - gap) / 2;
			if (gap <= 0 || shrink < 0.002) {
				continue;
			}
			// 离对面孔不到（线宽 + 间距）/ 2 的那一条削掉，平行边正好让出 shrink
			const keep = (minWeb + gap) / 2;
			a.cuts.push(...offset(b.paths, keep, 'round'));
			b.cuts.push(...offset(a.paths, keep, 'round'));
			pairs.push([i, j]);
			maxShrink = Math.max(maxShrink, shrink);
		}
	}
	// 孔本来就窄的话再削就直接堵死了，这种宁可不动，留给可打印性检查去报
	const minOpening = minWeb * 0.75;
	const trim = (paths: Paths, cuts: Paths): Paths => {
		if (!cuts.length) {
			return paths;
		}
		const trimmed = clean(difference(paths, union(cuts))).filter(p => Math.abs(pathArea(p)) >= MIN_APERTURE_AREA);
		return trimmed.length && offset(trimmed, -minOpening / 2, 'miter').length ? trimmed : paths;
	};
	const first = parts.map(part => trim(part.paths, part.cuts));
	// 平行边这样就够了；圆角焊盘两头还会留下离得近的小尖角，再按削完的形状补一刀
	const second: Paths[] = first.map(() => []);
	for (const [i, j] of pairs) {
		second[i].push(...offset(first[j], minWeb * 0.98, 'round'));
		second[j].push(...offset(first[i], minWeb * 0.98, 'round'));
	}
	const result: Paths = [];
	let count = 0;
	first.forEach((paths, i) => {
		const final = trim(paths, second[i]);
		if (final !== parts[i].paths) {
			count++;
		}
		result.push(...final);
	});
	return { apertures: count ? result : apertures, fix: { count, maxShrink: count ? maxShrink : 0 } };
}

// 两个多边形外轮廓之间的最近距离（mm）
function gapBetween(a: Paths[number], b: Paths[number]): number {
	let best = Infinity;
	const scan = (points: Paths[number], edges: Paths[number]) => {
		for (const p of points) {
			for (let i = 0; i < edges.length; i++) {
				best = Math.min(best, pointToSegment(p, edges[i], edges[(i + 1) % edges.length]));
			}
		}
	};
	scan(a, b);
	scan(b, a);
	return best / SCALE;
}

function pointToSegment(p: Paths[number][number], a: Paths[number][number], b: Paths[number][number]): number {
	const dx = b.X - a.X;
	const dy = b.Y - a.Y;
	const len = dx * dx + dy * dy;
	const t = len ? Math.max(0, Math.min(1, ((p.X - a.X) * dx + (p.Y - a.Y) * dy) / len)) : 0;
	return Math.hypot(p.X - a.X - t * dx, p.Y - a.Y - t * dy);
}

function cornerBlocks(box: Bounds, params: StencilParams): Paths {
	const size = toUnits(params.cornerLength + params.frameWidth + params.clearance) * 2;
	return [
		rect(box.minX, box.minY, size, size),
		rect(box.maxX, box.minY, size, size),
		rect(box.maxX, box.maxY, size, size),
		rect(box.minX, box.maxY, size, size),
	];
}

// 取板缺口：在长边中点把围框切开，手指能按住板子把钢网揭起来
function notchCuts(box: Bounds, params: StencilParams): Paths {
	const w = box.maxX - box.minX;
	const h = box.maxY - box.minY;
	const cx = (box.minX + box.maxX) / 2;
	const cy = (box.minY + box.maxY) / 2;
	const depth = toUnits(params.frameWidth + params.clearance + 1) * 2;
	const along = Math.max(w, h);
	// 板子太小就不切了，否则围框剩不下多少
	const width = toUnits(params.notchWidth);
	if (along < width * 2.5) {
		return [];
	}
	return w >= h
		? [rect(cx, box.minY, width, depth), rect(cx, box.maxY, width, depth)]
		: [rect(box.minX, cy, depth, width), rect(box.maxX, cy, depth, width)];
}

// 在板子的尖角处给围框挖一个小圆，避免打印内角发胖卡不进去
function reliefCuts(board: Paths, params: StencilParams): Paths {
	const radius = toUnits(params.clearance + Math.max(0.5, params.nozzle * 1.25));
	const minEdge = 0.3 * SCALE;
	const cuts: Paths = [];
	for (const path of board) {
		if (pathArea(path) <= 0) {
			continue;
		}
		const n = path.length;
		for (let i = 0; i < n; i++) {
			const prev = path[(i + n - 1) % n];
			const cur = path[i];
			const next = path[(i + 1) % n];
			const ax = cur.X - prev.X;
			const ay = cur.Y - prev.Y;
			const bx = next.X - cur.X;
			const by = next.Y - cur.Y;
			const la = Math.hypot(ax, ay);
			const lb = Math.hypot(bx, by);
			if (la < minEdge || lb < minEdge) {
				continue; // 圆弧离散出来的小段不算尖角
			}
			const cross = ax * by - ay * bx;
			const turn = Math.atan2(cross, ax * bx + ay * by);
			// 外轮廓逆时针，左转且转角够大才是凸尖角
			if (turn > (40 * Math.PI) / 180) {
				cuts.push(circle(cur.X, cur.Y, radius, 24));
			}
		}
	}
	return cuts;
}

export interface NozzlePreset {
	nozzle: number;
	thickness: number;
	compensation: number;
	clearance: number;
	// 切片建议
	layerHeight: number;
	lineWidth: number;
	// 这个喷嘴大概能做到的最小脚距（mm）
	minPitch: number;
}

// 换喷嘴时一起带出来的推荐值，都是经验数。
// 细喷嘴钢网薄、孔会打小一点所以略放大；粗喷嘴钢网厚锡膏多，孔缩小刚好抵掉，不用补
export const NOZZLE_PRESETS: NozzlePreset[] = [
	{ nozzle: 0.2, thickness: 0.12, compensation: 0.03, clearance: 0.1, layerHeight: 0.12, lineWidth: 0.22, minPitch: 0.4 },
	{ nozzle: 0.25, thickness: 0.14, compensation: 0.02, clearance: 0.12, layerHeight: 0.14, lineWidth: 0.27, minPitch: 0.5 },
	{ nozzle: 0.4, thickness: 0.2, compensation: 0, clearance: 0.15, layerHeight: 0.2, lineWidth: 0.42, minPitch: 0.65 },
	{ nozzle: 0.6, thickness: 0.24, compensation: 0, clearance: 0.2, layerHeight: 0.24, lineWidth: 0.62, minPitch: 1.27 },
];

export const NOZZLE_RANGE = { min: 0.1, max: 1.2 };

/** 常见喷嘴直接查表，别的尺寸（0.3、0.5、0.8…）在相邻两档之间按比例插值 */
export function nozzlePreset(nozzle: number): NozzlePreset {
	const value = Math.min(NOZZLE_RANGE.max, Math.max(NOZZLE_RANGE.min, nozzle));
	const exact = NOZZLE_PRESETS.find(p => Math.abs(p.nozzle - value) < 1e-6);
	if (exact) {
		return exact;
	}
	// 表外的按最近一段外推
	const i = Math.min(NOZZLE_PRESETS.length - 2, Math.max(0, NOZZLE_PRESETS.findIndex(p => p.nozzle > value) - 1));
	const a = NOZZLE_PRESETS[i];
	const b = NOZZLE_PRESETS[i + 1];
	const k = (value - a.nozzle) / (b.nozzle - a.nozzle);
	const mix = (key: Exclude<keyof NozzlePreset, 'nozzle'>, min = 0) => Math.max(min, round(a[key] + (b[key] - a[key]) * k));
	return {
		nozzle: round(value),
		thickness: mix('thickness', 0.06),
		compensation: mix('compensation'),
		clearance: mix('clearance', 0.05),
		layerHeight: mix('layerHeight', 0.04),
		lineWidth: mix('lineWidth', 0.1),
		minPitch: mix('minPitch', 0.2),
	};
}

function round(value: number): number {
	return Math.round(value * 100) / 100;
}

export function applyNozzle(params: StencilParams, nozzle: number): StencilParams {
	const preset = nozzlePreset(nozzle);
	// 合并成条是冲着某个喷嘴打不出单孔才开的，换了喷嘴让检查按新喷嘴重新判断
	const mergeRows = preset.nozzle === params.nozzle && params.mergeRows;
	return { ...params, nozzle: preset.nozzle, thickness: preset.thickness, compensation: preset.compensation, clearance: preset.clearance, mergeRows };
}
