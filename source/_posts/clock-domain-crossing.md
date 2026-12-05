---
title: 跨时钟域（CDC）设计：同步器、握手与异步FIFO
date: 2026-11-16 20:40:00
categories:
  - 设计方法
  - CDC
tags:
  - CDC
  - 亚稳态
  - 异步FIFO
  - Verilog
description: 从亚稳态的物理原因出发，整理单比特同步、脉冲同步、握手协议和异步 FIFO 的写法与约束，附一份 CDC 检查清单。
---

只要设计里有两个不同源的时钟，就一定有跨时钟域路径。CDC 问题的可怕之处在于：**仿真大概率是对的，硅片上偶尔是错的**。而“偶尔”意味着复现困难、定位昂贵。

这篇笔记整理 CDC 的成因、常用结构和约束方法，重点放在能直接落地的 RTL 模板。

<!--more-->

## 亚稳态：不是“没同步好”，而是物理规律

当触发器的 D 端在时钟沿附近的建立/保持窗口内发生变化，输出可能进入一个既非 0 也非 1 的中间电平，并在一段时间后随机稳定到某一侧。这就是**亚稳态（metastability）**。

关键结论：

- 亚稳态**无法被完全消除**，只能把它的平均无故障时间（MTBF）提高到可接受的水平
- 两级同步器能把 MTBF 从“几年一次”提升到“几千年一次”
- 同步器只保证**稳定**，不保证**数据不丢**；多比特数据还会遇到**一致性**问题

```text
异步输入 ──► [FF1] ──► [FF2] ──► 同步后的信号
              ▲        ▲
             clk      clk        （同一目的时钟域）
```

## 单比特电平同步器

最基础的结构是两级（或三级）触发器串联：

```systemverilog
module cdc_sync #(
  parameter int STAGES = 2
) (
  input  logic clk_dst,
  input  logic rst_dst_n,
  input  logic d_async,
  output logic q_sync
);

  (* ASYNC_REG = "TRUE" *) logic [STAGES-1:0] sync_q;

  always_ff @(posedge clk_dst or negedge rst_dst_n) begin
    if (!rst_dst_n) sync_q <= '0;
    else             sync_q <= {sync_q[STAGES-2:0], d_async};
  end

  assign q_sync = sync_q[STAGES-1];

endmodule
```

要点：

- `ASYNC_REG` 属性告诉综合/布局工具把这几级触发器放在一起，减少布线延迟和亚稳态传播
- 同步器**只能同步单比特电平信号**，且该信号在目的时钟域至少稳定若干个周期
- 不要把同步器用在多比特总线上，也不要在同步器前加组合逻辑

> 常见错误：把 `bus[7:0]` 的每一位分别打两拍，然后直接使用。由于各位的布线延迟不同，目的域可能采到一个“半新半旧”的值。这种错误在仿真里几乎看不出来。

## 脉冲同步：把单周期脉冲搬到另一个时钟域

如果源域给的是一个单周期脉冲，直接打两拍会丢失（目的时钟可能根本采不到）。常用做法是**翻转同步（toggle synchronizer）**：

```systemverilog
module cdc_pulse_sync (
  input  logic clk_src,
  input  logic rst_src_n,
  input  logic pulse_src,
  input  logic clk_dst,
  input  logic rst_dst_n,
  output logic pulse_dst
);

  // 源域：每个输入脉冲翻转一次
  logic toggle_src;
  always_ff @(posedge clk_src or negedge rst_src_n) begin
    if (!rst_src_n)     toggle_src <= 1'b0;
    else if (pulse_src) toggle_src <= ~toggle_src;
  end

  // 目的域：两级同步后做边沿检测
  (* ASYNC_REG = "TRUE" *) logic [2:0] sync_dst;
  always_ff @(posedge clk_dst or negedge rst_dst_n) begin
    if (!rst_dst_n) sync_dst <= '0;
    else             sync_dst <= {sync_dst[1:0], toggle_src};
  end

  assign pulse_dst = sync_dst[2] ^ sync_dst[1];

endmodule
```

限制：

- 输入脉冲之间的间隔必须大于目的时钟域的同步延迟（通常 ≥ 2~3 个目的时钟周期）
- 如果脉冲可能背靠背到来，需要加握手或 FIFO，而不是简单翻转

## 多比特数据：三种可靠结构

### 1. 握手（handshake）

源域把数据放稳，发 `req`；目的域同步 `req` 后采样数据，回 `ack`；源域同步 `ack` 后撤销 `req`。

```systemverilog
// 源域（简化）
logic        req_q;
logic [31:0] data_q;

always_ff @(posedge clk_src or negedge rst_n) begin
  if (!rst_n) begin
    req_q  <= 1'b0;
    data_q <= '0;
  end else if (send && !req_q) begin
    data_q <= payload;
    req_q  <= 1'b1;
  end else if (ack_sync) begin
    req_q  <= 1'b0;
  end
end
```

特点：

- 数据在 `req` 有效期间保持稳定，目的域可以安全采样
- 吞吐率受往返延迟限制，适合低频、控制类传输
- 必须保证 `req`/`ack` 各自经过同步器，且状态机不会死锁

### 2. 异步 FIFO

这是高吞吐跨时钟域的标准答案：双端口存储器 + 格雷码读写指针 + 同步器。

```text
写域                              读域
wptr (binary) ──► gray ──► [同步] ──► 读侧空判断
wdata ─────────► RAM ──────────────► rdata
                                  rptr (binary) ──► gray ──► [同步] ──► 写侧满判断
```

为什么用格雷码？因为相邻两个指针值只有 1 位变化，跨域同步时最多出现“旧值或新值”，不会出现多个位同时跳变导致的错误组合。

一个最小的异步 FIFO 骨架：

```systemverilog
module async_fifo #(
  parameter int WIDTH = 32,
  parameter int DEPTH = 16,               // 2 的幂
  parameter int AW    = $clog2(DEPTH)
) (
  input  logic             wclk,
  input  logic             wrst_n,
  input  logic             winc,
  input  logic [WIDTH-1:0] wdata,
  output logic             wfull,

  input  logic             rclk,
  input  logic             rrst_n,
  input  logic             rinc,
  output logic [WIDTH-1:0] rdata,
  output logic             rempty
);

  localparam int PW = AW + 1;             // 多一位用于区分满/空

  logic [WIDTH-1:0] mem [DEPTH];
  logic [PW-1:0]    wbin, wgray, rbin, rgray;
  logic [PW-1:0]    wgray_sync, rgray_sync;

  // ---- 写域 ----
  wire [PW-1:0] wbin_nxt  = wbin + (winc & ~wfull);
  wire [PW-1:0] wgray_nxt = (wbin_nxt >> 1) ^ wbin_nxt;

  always_ff @(posedge wclk or negedge wrst_n) begin
    if (!wrst_n) begin
      wbin  <= '0;
      wgray <= '0;
    end else begin
      wbin  <= wbin_nxt;
      wgray <= wgray_nxt;
    end
  end

  always_ff @(posedge wclk) begin
    if (winc && !wfull) mem[wbin[AW-1:0]] <= wdata;
  end

  // 读指针同步到写域（两级）
  (* ASYNC_REG = "TRUE" *) logic [PW-1:0] rgray_wsync1, rgray_wsync2;
  always_ff @(posedge wclk or negedge wrst_n) begin
    if (!wrst_n) begin
      rgray_wsync1 <= '0;
      rgray_wsync2 <= '0;
    end else begin
      rgray_wsync1 <= rgray;
      rgray_wsync2 <= rgray_wsync1;
    end
  end

  // 满：高两位相反，其余位相同
  assign wfull = (wgray_nxt == {~rgray_wsync2[PW-1:PW-2], rgray_wsync2[PW-3:0]});

  // ---- 读域 ----
  wire [PW-1:0] rbin_nxt  = rbin + (rinc & ~rempty);
  wire [PW-1:0] rgray_nxt = (rbin_nxt >> 1) ^ rbin_nxt;

  always_ff @(posedge rclk or negedge rrst_n) begin
    if (!rrst_n) begin
      rbin  <= '0;
      rgray <= '0;
    end else begin
      rbin  <= rbin_nxt;
      rgray <= rgray_nxt;
    end
  end

  assign rdata  = mem[rbin[AW-1:0]];

  // 写指针同步到读域（两级）
  (* ASYNC_REG = "TRUE" *) logic [PW-1:0] wgray_rsync1, wgray_rsync2;
  always_ff @(posedge rclk or negedge rrst_n) begin
    if (!rrst_n) begin
      wgray_rsync1 <= '0;
      wgray_rsync2 <= '0;
    end else begin
      wgray_rsync1 <= wgray;
      wgray_rsync2 <= wgray_rsync1;
    end
  end

  // 空：读写格雷码完全相同
  assign rempty = (rgray_nxt == wgray_rsync2);

endmodule
```

这段代码为了篇幅做了简化，工程使用前至少还要确认：

- 存储体是双端口 RAM，读写同地址行为已定义
- 复位释放是同步的，且两个域可以独立复位
- 满/空判断使用的是**下一拍**指针，避免组合逻辑回环
- 格雷码只在指针按顺序递增时成立，不能有跳转或回退

### 3. 多比特 MUX 同步（recirculation mux）

适用于“配置类”多比特数据：数据保持稳定，等同步后的选通信号到达再切换。结构上比 FIFO 简单，但吞吐率低、延迟大，不适合流式数据。

## 约束怎么写

CDC 路径的约束目标不是“满足某个频率”，而是**告诉工具这条路径不需要按单周期 timing 检查，同时限制布线延迟**。

```tcl
# 慢速控制信号，两级同步，不按周期检查
set_false_path -from [get_clocks clk_a] -to [get_clocks clk_b]

# 多比特数据总线：限制最大延迟，避免位间偏斜过大
set_max_delay 2.0 -datapath_only \
  -from [get_cells src_reg*] -to [get_cells dst_sync_reg*]

# 异步 FIFO 的格雷码指针
set_max_delay 1.5 -datapath_only \
  -from [get_clocks clk_w] -to [get_clocks clk_r]
```

原则：

- 对**同步器输入**使用 `set_false_path`（或 `set_clock_groups -asynchronous`）
- 对**多比特数据**使用 `set_max_delay -datapath_only`，而不是简单 false path
- 同步器之间不要再插组合逻辑
- 用 CDC 工具（SpyGlass CDC、Questa CDC、VC CDC）做结构检查，不要只靠 STA

## CDC 检查清单

- [ ] 每个时钟域都有明确的时钟定义和频率
- [ ] 所有跨域单比特信号都经过 ≥ 2 级同步器
- [ ] 多比特数据没有逐位同步，使用了握手 / FIFO / MUX 同步
- [ ] 同步器使用 `ASYNC_REG`，布局时被约束在一起
- [ ] 跨域信号在源域保持稳定足够长时间
- [ ] 复位释放经过同步，且各域复位顺序有文档
- [ ] 异步 FIFO 的深度、格雷码、满/空逻辑经过形式验证
- [ ] CDC 工具报告为零违例，每条 waiver 都有理由
- [ ] 跨域路径有对应的 SDC 约束，STA 中没有“意外通过”的路径

CDC 做得好不好，往往不体现在功能仿真里，而体现在**流片后的良率、偶发死机和无法复现的现场问题**里。把同步器写规范、把约束写清楚，是性价比最高的一笔投入。
