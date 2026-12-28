import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startGuard } from './shell/guard';
import { desk } from './store/desk';
import './style/index.css';

/** For the console: what the panel holds right now. */
Object.defineProperty(window, 'pt', { value: { desk, link: desk.link, host: desk.host, get story() { return desk.get().story; }, get library() { return desk.get().library; } } });
createRoot(document.getElementById('root')!).render(<App />);
startGuard();
void desk.connect();
