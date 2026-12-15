/**
 * 故事链兼容门面：实现已拆分到 src/engines/arc/*。
 * 保留原有全部公共导出，既有导入点无需修改。
 */
export * from './engines/arc/arcPrompts.js';
export * from './engines/arc/arcParser.js';
export * from './engines/arc/arcStateMachine.js';
export * from './engines/arc/arcPlanner.js';
export * from './engines/arc/arcRhythm.js';
export * from './engines/arc/arcOrchestration.js';
export { parseCustomHeaders } from './core/transport.js';
