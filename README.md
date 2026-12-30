```text
SYS.MODULE // VOICE-CORE
CLASS      :: SELF-HOSTED AUDIO ARCHIVE & GALLERY SERVER
RUNTIME    :: PYTHON 3.12 + SQLITE FTS5 + REACT 19
```

# VOICE-CORE

[![IMAGE](https://img.shields.io/badge/DOCKER_HUB-voice--core-F3C704?style=flat-square&labelColor=191919)](https://hub.docker.com/r/hyperastra/voice-core)
[![ARCH](https://img.shields.io/badge/PLATFORM-amd64_%7C_arm64-191919?style=flat-square&labelColor=35373C)](https://github.com/hyperaster/voice-core/actions)
[![UI](https://img.shields.io/badge/WEBUI-Endfield_x_PRTS-00FFA2?style=flat-square&labelColor=191919)](#01--overview)

> 自托管音声作品库、目录级画廊灯箱与全局浮窗播放器（**VOICE HUB**）。基于 Python 3.12 + SQLite WAL/FTS5 与 React 19 构建，支持 WebP 缩略图缓存、原生 Range 206 流式播放、首次建管多账号认证及可选 FFmpeg 移动端转码。

---

## 01 // OVERVIEW

- **Endfield × PRTS WebUI**：PC 与移动端自适应布局，默认跟随系统深浅主题与动态图标（炭灰深色 / 混凝土浅灰），统一工业黄 `#F3C704`，内置渲染异常恢复与筛选状态保持。
- **增量扫描与稳态缓存**：Python 3.12 + SQLite WAL/FTS5 增量扫盘（按目录 `mtime` 跳过未变更作品、保持封面浏览器缓存不失效），自动清理孤儿封面与 LRU 淘汰缩略图缓存，支持后台一键清理缓存与强制全量重扫。
- **高并发媒体引擎**：原生 HTTP/1.1 Range 206 流式传输、FFmpeg 音视频流式转码并发限流与线程上限保护、内置 WebP 缩略图磁盘缓存。
- **结构化媒体分类**：音频按格式（`MP3` / `WAV` / `FLAC` / `M4A`）与音效变体（`有 SE` / `弱 SE` / `无 SE` / `特典`）自动分组；图片、视频与文档独立分栏并保留原目录结构；详情页支持单作重新刮削与整包 `.ZIP` 下载。
- **专业画廊与文档阅览**：支持滚轮与双指缩放、拖拽平移、90° 旋转、水平翻转、适配视图与缩略图胶片条；内置离线 PDF 查看器支持手势翻页与单次高清渲染；字幕与附带文本自动支持 UTF-8 / Shift-JIS 解码。
- **全局浮窗播放器**：支持跨目录断点续播、打开视频自动暂停音频、桌面快捷键（`Space`/`←`/`→`/`M`）、系统锁屏进度条与快进快退控制（MediaSession）、顺序/单曲/列表循环/随机、倍速、定时关闭与同步滚动字幕。
- **精细筛选与专辑收藏**：支持全文检索、年龄分级、字幕筛选、**「屏蔽已听/在听」**快捷切换（与随机挑一部联动）、想听/在听/已听全状态筛选、自定义收藏夹重命名与多账号权限管理。
- **内置刮削与通知**：支持元数据刮削（可选 HTTP/HTTPS 代理）及内置 `ntfy` 入库通知推送。

---

## 02 // DEPLOYMENT

```yaml
services:
  voice-hub:
    image: hyperastra/voice-core:latest
    container_name: voice-hub
    restart: unless-stopped
    ports:
      - "11020:11020"
    environment:
      - TZ=Asia/Shanghai
      - VH_PORT=11020
      - VH_DATA_DIR=/data
      - VH_LIBRARY_ROOT=/library
      # - VH_PROXY=http://proxy:port
    volumes:
      - ./data:/data
      - ./library:/library:ro
```

### 环境变量

| 变量 | 默认 | 说明 |
| :--- | :--- | :--- |
| `VH_HOST` | `0.0.0.0` | HTTP 监听地址 |
| `VH_PORT` | `11020` | HTTP 服务端口 |
| `VH_DATA_DIR` | `/data` | 数据库、封面与 WebP 缩略图缓存目录 |
| `VH_LIBRARY_ROOT` | `/library` | 只读挂载的音声媒体库根目录 |
| `VH_SCAN_WORKERS` | `8` | 媒体库并发扫描线程数 |
| `VH_PROXY` | 空 | 初始刮削代理地址（后续可在 WebUI 系统设置中修改） |

启动后访问 `http://<host>:11020`，首次打开按初始化向导创建首个管理员账号即可开始扫描入库。
