import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * 测试隔离配置目录。
 *
 * 开发机上存在 dingtalk.local.json / runtime.local.json（生产部署要用），
 * 不隔离的话「未配置应当落 demo」这类用例会读到真实凭据而失败。
 */
process.env.QMS_CONFIG_DIR = mkdtempSync(path.join(tmpdir(), "qms-test-config-"));
