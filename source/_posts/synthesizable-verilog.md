---
title: 可综合Verilog的十条规则
date: 2026-11-08 10:15:00
categories:
  - RTL设计
tags:
  - Verilog
  - SystemVerilog
  - 综合
  - 编码规范
description: 综合器不会读心术。整理十条能写进团队规范的 RTL 规则，避免 latch、仿真综合不一致和不可测逻辑。
---

“仿真过了”不等于“电路对”。综合器只认 RTL 的语义，不认你的意图；仿真器则可能宽容地接受很多不可综合、不可收敛的写法。两者之间的缝隙，就是 bug 的温床。

这篇笔记整理十条我在实际项目里反复强调的规则，每条都给出正反例。

<!--more-->

## 规则一：组合逻辑用 `always_comb` / `always @*`，并写全默认值

组合逻辑必须覆盖所有输入分支，否则综合器会推断出锁存器（latch）。

```systemverilog
// ❌ 有 latch：sel 为 2 时 y 未赋值
always @(*) begin
  case (sel)
    2'd0: y = a;
    2'd1: y = b;
  endcase
end

// ✅ 先给默认值，再覆盖
always_comb begin
  y = '0;
  case (sel)
    2'd0: y = a;
    2'd1: y = b;
    default: y = '0;
  endcase
end
```

SystemVerilog 的 `always_comb` 会由工具检查敏感列表和 latch 推断，比 `always @*` 更安全。

## 规则二：时序逻辑用非阻塞赋值，组合逻辑用阻塞赋值

```systemverilog
// ✅ 时序：非阻塞
always_ff @(posedge clk) begin
  q1 <= d;
  q2 <= q1;      // 两级寄存器，符合预期
end

// ✅ 组合：阻塞
always_comb begin
  sum = a + b;
  y   = sum & mask;
end
```

在同一个 `always` 块里混用两种赋值，是仿真/综合不一致的经典来源。规则很简单：**看到时钟就用 `<=`，没有时钟就用 `=`**。

## 规则三：一个 `always` 块只描述一个寄存器

```systemverilog
// ❌ 多个寄存器混在一起，复位和使能条件容易错位
always_ff @(posedge clk) begin
  if (en)      a <= a + 1;
  if (clear)   b <= '0;
end

// ✅ 分开描述，意图清晰
always_ff @(posedge clk) begin
  if (en) a <= a + 1;
end

always_ff @(posedge clk) begin
  if (clear) b <= '0;
end
```

这不是语法要求，而是可读性和可维护性要求。一个块里塞太多逻辑，review 时几乎无法确认优先级。

## 规则四：不要用 `initial`、`#delay`、`force` 描述硬件

```systemverilog
// ❌ 只对仿真有意义，综合器会忽略或报错
initial begin
  state = IDLE;
  #10 state = RUN;
end

// ✅ 用复位初始化
always_ff @(posedge clk or negedge rst_n) begin
  if (!rst_n) state <= IDLE;
  else        state <= state_nxt;
end
```

`initial` 在 FPGA 上有时可用于寄存器初值，但在 ASIC 流程里不应依赖。延迟语句属于测试平台，不属于 RTL。

## 规则五：时钟和复位不要经过组合逻辑

```systemverilog
// ❌ 门控时钟用普通与门，会产生毛刺
assign gclk = clk & enable;

// ✅ 使用工艺库的集成时钟门控单元（ICG）
CLKGATETST_X1 u_icg (
  .CK  (clk),
  .E   (enable),
  .SE  (scan_en),
  .GCK (gclk)
);
```

同理，复位信号也不要用 LUT 拼出来。时钟/复位网络需要专门的缓冲、平衡和保护，综合与后端都会特殊处理。

## 规则六：跨时钟域信号必须显式同步

```systemverilog
// ❌ 直接使用异步信号
assign start = ext_start;

// ✅ 两级同步（仅适用于单比特电平）
(* ASYNC_REG = "TRUE" *) logic [1:0] start_sync;
always_ff @(posedge clk or negedge rst_n) begin
  if (!rst_n) start_sync <= '0;
  else        start_sync <= {start_sync[0], ext_start};
end
assign start = start_sync[1];
```

多比特数据不能逐位同步。用握手、异步 FIFO 或 MUX 同步，具体见[跨时钟域设计](/2026/11/clock-domain-crossing/)。

## 规则七：位宽要显式，避免隐式截断和扩展

```systemverilog
logic [7:0]  a;
logic [15:0] b;
logic [15:0] y;

// ❌ 先按 8 位运算再扩展，可能丢进位
assign y = a + 8'd1;

// ✅ 先扩展再运算
assign y = {8'd0, a} + 16'd1;
```

常见坑：

- 比较两个不同位宽的信号，短的一侧被零扩展或有符号扩展
- 移位量超过位宽，行为依赖工具
- 有符号/无符号混用，比较结果与预期相反

建议在模块端口和内部关键信号上全部写定位宽，并开启 lint 的位宽检查。

## 规则八：状态机三段式，状态编码显式

```systemverilog
typedef enum logic [1:0] {
  IDLE  = 2'b00,
  FETCH = 2'b01,
  EXEC  = 2'b10,
  DONE  = 2'b11
} state_t;

state_t state, state_nxt;

// 1) 状态寄存器
always_ff @(posedge clk or negedge rst_n) begin
  if (!rst_n) state <= IDLE;
  else        state <= state_nxt;
end

// 2) 次态组合逻辑
always_comb begin
  state_nxt = state;
  case (state)
    IDLE:  if (start) state_nxt = FETCH;
    FETCH: state_nxt = EXEC;
    EXEC:  state_nxt = DONE;
    DONE:  state_nxt = IDLE;
    default: state_nxt = IDLE;
  endcase
end

// 3) 输出逻辑（Moore 输出只依赖 state）
assign busy = (state != IDLE);
```

三段式的好处：状态转移和输出解耦，便于加断言、做形式验证和后期修改。`default` 分支不能省，否则综合器可能推断出非法状态的行为。

## 规则九：参数化，但不要过度参数化

```systemverilog
module fifo #(
  parameter int WIDTH = 32,
  parameter int DEPTH = 16,
  parameter int AW    = $clog2(DEPTH)
) (
  input  logic             clk,
  input  logic             rst_n,
  // ...
);
```

参数化的边界：

- 位宽、深度、地址宽度适合参数化
- 结构性差异（单口/双口、同步/异步）不适合用一堆 `generate if` 塞进一个模块
- 参数之间的一致性要在 elaboration 阶段用 `$error` / assertion 检查

## 规则十：为验证和 DFT 留接口

可综合不等于可验证、可测试。好的 RTL 会主动提供：

- 关键状态的断言接口（`assert property`）
- 统一的错误/中断上报
- 扫描使能、测试模式端口
- 可观测的计数器与状态寄存器

```systemverilog
// 综合时保留，便于波形调试
(* mark_debug = "true" *) logic [7:0] dbg_state;
```

## 附：提交前自查

- [ ] lint 零 error，warning 逐条确认
- [ ] 没有 latch，没有组合环
- [ ] 所有时序逻辑使用非阻塞赋值
- [ ] 时钟/复位未经过组合逻辑
- [ ] 跨时钟域路径全部同步并有约束
- [ ] 位宽、符号、移位量检查通过
- [ ] 状态机有 default 和非法状态处理
- [ ] 复位值和复位释放顺序符合规格
- [ ] 综合后 WNS/TNS 在预算内，无意外 critical path

这些规则并不高深，难的是在进度压力下仍然坚持。RTL 是整条流程的源头，源头上的每一次妥协，后面都要用成倍的时间偿还。
