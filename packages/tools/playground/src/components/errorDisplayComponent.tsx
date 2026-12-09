import * as React from "react";
import { type GlobalState } from "../globalState";
import { type Observer } from "@dev/core";
import { type Nullable } from "core/types";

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

export class ErrorDisplayComponent extends React.Component<IErrorDisplayComponentProps, { error: Nullable<CompilationError>; unsupportedDocument: string | null }> {
    private _errorObserver: Nullable<Observer<Nullable<CompilationError>>> = null;
    private _unsupportedDocumentObserver: Nullable<Observer<string | null>> = null;

    public constructor(props: IErrorDisplayComponentProps) {
        super(props);

        this.state = { error: null, unsupportedDocument: props.globalState.unsupportedPlaygroundDocument };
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
        if (this.state.unsupportedDocument !== globalState.unsupportedPlaygroundDocument) {
            this.setState({ unsupportedDocument: globalState.unsupportedPlaygroundDocument });
        }
    }

    public override componentWillUnmount() {
        this._errorObserver?.remove(true);
        this._unsupportedDocumentObserver?.remove(true);
    }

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
