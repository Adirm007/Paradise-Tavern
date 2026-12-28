/** A screen that breaks says so and offers a way on, instead of leaving a blank page. */
import { Component, type ReactNode } from 'react';
import { Button } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { desk } from '../store/desk';

export class Boundary extends Component<{ children: ReactNode; name: string; reset?: unknown }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  override componentDidCatch(error: Error) { console.error(`[${this.props.name}]`, error); }
  override componentDidUpdate(before: { reset?: unknown }) { if (this.state.error && before.reset !== this.props.reset) this.setState({ error: null }); }
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <div className="pt-broken" role="alert"><Icon name="warn" size={34} /><h2>{this.props.name}没能显示出来</h2><p>{error.message}</p><div className="pt-row"><Button kind="main" icon="again" onClick={() => this.setState({ error: null })}>再试一次</Button><Button icon="shelf" onClick={() => { this.setState({ error: null }); desk.go({ at: 'library' }); }}>回到书库</Button><Button kind="quiet" icon="copy" onClick={() => void desk.copyOut(`${this.props.name}\n${error.stack ?? error.message}`)}>复制错误信息</Button></div></div>;
  }
}
