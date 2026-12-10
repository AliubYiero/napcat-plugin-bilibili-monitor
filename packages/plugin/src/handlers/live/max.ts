/**
 * 查看或设置直播监听上限 (权限与作用域由指令分发层按参数形态校验)
 */

import { createMaxHandler, MAX_COMMAND_SPECS } from '../maxCommand';

export const maxLiveHandler = createMaxHandler(
    MAX_COMMAND_SPECS.live,
);
