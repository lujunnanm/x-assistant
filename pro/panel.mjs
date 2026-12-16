import {initBilling} from './payment-ui.mjs';
import {createApiGuide} from './api-guide.mjs';

const guide=createApiGuide({billing:true});
initBilling({onAccess:state=>guide.setActive(state.status==='active'&&state.expiresAt>Date.now()&&(!state.offline||state.leaseUntil>Date.now()))});
