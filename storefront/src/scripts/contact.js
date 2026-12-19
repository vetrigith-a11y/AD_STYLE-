import { $, copyText } from './core/utils.js';

export function initContact(){
$('copy-ph').onclick=function(){copyText('+91 89735 45849','Number copied')};
}
