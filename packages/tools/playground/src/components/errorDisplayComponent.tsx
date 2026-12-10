import * as React from "react";
import { type GlobalState } from "../globalState";
import { Logger, type Observer } from "@dev/core";
import { type Nullable } from "core/types";
import { ReloadWithLocalDraft } from "../tools/loadManager";

import "../scss/errorDisplay.scss";

interface IErrorDisplayComponentProps {
    globalState: GlobalState;
}

export class CompilationError {
    message:
        | string
        | {
              messageText: string;
          };
    lineNumber?: number;
    columnNumber?: number;
}

interface IErrorDisplayComponentState {
    error: Nullable<CompilationError>;
    unsupportedDocument: string | null;
    runtimeStalled: boolean;
    reloadError: string | null;
}

export class ErrorDisplayComponent extends React.Component<IErrorDisplayComponentProps, IErrorDisplayComponentState> {
    private _errorObserver: Nullable<Observer<Nullable<CompilationError>>> = null;
    private _unsupportedDocumentObserver: Nullable<Observer<string | null>> = null;
    private _runtimeStalledObserver: Nullable<Observer<boolean>> = null;

    public constructor(props: IErrorDisplayComponentProps) {
        super(props);

        this.state = { error: null, unsupportedDocument: props.globalState.unsupportedPlaygroundDocument, runtimeStalled: false, reloadError: null };
    }

    public override componentDidMount() {
        const { globalState } = this.props;
        this._errorObserver = globalState.onErrorObservable.add((err) => {
            if (!globalState.unsupportedPlaygroundDocument) {
                this.setState({ error: err });
            }
        });
        this._unsupportedDocumentObserver = globalState.onUnsupportedPlaygroundDocumentChangedObservable.add((unsupportedDocument) => {
            this.setState({ unsupportedDocument, error: null });
        });
        this._runtimeStalledObserver = globalState.onLegacyRuntimeStalledObservable.add((runtimeStalled) => this.setState({ runtimeStalled, reloadError: null }));
        if (this.state.unsupportedDocument !== globalState.unsupportedPlaygroundDocument) {
            this.setState({ unsupportedDocument: globalState.unsupportedPlaygroundDocument });
        }
    }

    public override componentWillUnmount() {
        this._errorObserver?.remove(true);
        this._unsupportedDocumentObserver?.remove(true);
        this._runtimeStalledObserver?.remove(true);
    }

    private _reload = () => {
        try {
            ReloadWithLocalDraft(this.props.globalState);
        } catch (error) {
            const message = error instanceof Error ? error.message : "Could not reload the Playground. Copy your work before reloading.";
            Logger.Error(message);
            this.setState({ reloadError: message });
        }
    };

    private _onClick() {
        if (this.state.error && this.state.error.lineNumber && this.state.error.columnNumber) {
            const position = {
                lineNumber: this.state.error.lineNumber,
                column: this.state.error.columnNumber,
            };

            this.props.globalState.onNavigateRequiredObservable.notifyObservers(position);
        }
        this.setState({ error: null });
    }

    public override render() {
        if (this.state.unsupportedDocument) {
            return (
                <div className="error-display" role="status">
                    {this.state.unsupportedDocument}
                </div>
            );
        }
        if (this.state.runtimeStalled) {
            return (
                <div className="error-display" role="status">
                    {this.state.reloadError ?? "The previous scene has not stopped. Reload to run again without losing your code."}
                    <button type="button" onClick={this._reload}>
                        Reload Playground
                    </button>
                </div>
            );
        }
        if (!this.state.error) {
            return null;
        }

        return (
            <div className="error-display" onClick={() => this._onClick()}>
                {typeof this.state.error === "string" && this.state.error}
                {this.state.error.lineNumber && this.state.error.columnNumber && `Error at [${this.state.error.lineNumber}, ${this.state.error.columnNumber}]: `}
                {this.state.error.message && (typeof this.state.error.message === "string" ? this.state.error.message : this.state.error.message.messageText)}
            </div>
        );
    }
}
