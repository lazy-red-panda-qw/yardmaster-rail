# Yardmaster 内置地图

在项目根目录运行 `pnpm run convert:maps`，从本地源文件生成三张内置地图和一份旧局兼容地图。运行 `pnpm run check:maps` 会在内存中重新转换，逐字节比较 `public/maps` 的四份 JSON，发现差异时以非零状态退出。

- 橡树岭使用手绘地图源 `profiles/oakridge.source.json`。编辑手绘线形时修改该文件。
- 四日市读取 `scripts/raw/yokkaichi_osm.json`、`scripts/raw/yokkaichi_basemap_osm.json` 和 `profiles/yokkaichi.ts`。单独更新可运行 `pnpm run convert:yokkaichi`。
- 工务标准样板靶场由 `provingGround.ts` 构造。按 F9 进入，底部可按 T01 至 T18 定位。T18 的冒进试验使用该试验线上的调机，会在靶场存档中产生脱轨事故。

## 四日市版本

- 正式新局读取 `yokkaichi_signals44.json`，标识 `yokkaichi_signals44_v1`。[signals44.ts](signals44.ts) 以实尺车宽计算停车界限，逐对核对原始股道号、方向和信号编号，生成 44 架信号。四对 M6 留受控灯，M2 留自动闭塞灯，M10-2 留进站灯。联锁续排按站台出发点提前申请，停车仍受外端信号和道岔冲突范围约束。
- 51 架旧局使用 `yokkaichi_jr_yard.json` 和原标识 `yokkaichi_jr_yard_v1`。完整存档、紧凑自动档和 F5 快存分别按原标识恢复。两个版本共用站场和车流种子。涉及旧编号或几何的转换器更新，需要先复跑旧档回放并检查原有存档中的锁闭、放行与股道引用。
- 演练模式读取同一份 44 架正式数据，分开保存演练进度。启动方式见[游戏说明](../../README.md)。

## 端口与号数

`trackwork.ts` 在曲线平滑及闭塞分段后写入路由和设施。单开与双开按尖端、第一分支、第二分支排序。三开端口按尖端、左、中、右排序。交分与菱形使用循环顺序 A、B、C、D，直通弦为 A↔C、B↔D，转线为 A↔D 和 B↔C。固定菱形无活动状态。

节点可用 `turnoutNumber` 显式指定 6、8、9、12、16。OSM 可用 `railway:switch:ratio=1:12` 或 `railway:switch:number=12` 等标签。未指定时，按两中心线横向偏距首次达到 1.435 米处的夹角估算。短边在有效分歧弦末端测量。号数对应的侧股速度和阻力系数由 `src/core/trackwork.ts` 统一定义。

可在项目根目录下运行 `node tools/osm-converter/run.mjs all --dry-run` 做只读校验。将 `all` 换成 `oakridge`、`proving` 或 `yokkaichi` 可处理单图。
