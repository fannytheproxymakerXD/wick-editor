import React, { Component } from 'react';
import { createRoom, joinRoom } from './collaboration/transport';
import './room-lobby.scss';

class RoomLobby extends Component {
  constructor(props) {
    super(props);
    this.state = {
      serverName: '',
      password: '',
      displayName: '',
      color: '#8873f6',
      loading: false,
      error: '',
    };
  }

  updateField = (field) => (event) => {
    this.setState({ [field]: event.target.value, error: '' });
  }

  enterRoom = (action) => async (event) => {
    event.preventDefault();
    if (this.state.loading) {
      return;
    }

    this.setState({ loading: true, error: '' });
    try {
      const room = await action(
        this.state.serverName.trim(),
        this.state.password,
        this.state.displayName.trim(),
        this.state.color
      );
      this.props.onEnterRoom({
        ...room,
        color: this.state.color,
        isCreator: action === createRoom,
      });
    } catch (error) {
      this.setState({
        error: error.message || 'Could not connect to that server.',
        loading: false,
      });
    }
  }

  render() {
    const disabled = this.state.loading;

    return (
      <main className="room-lobby">
        <section className="room-lobby__card">
          <div className="room-lobby__brand">WICK EDITOR</div>
          <h1>Animation lobby</h1>
          <p className="room-lobby__intro">
            Create a server or join a friend. Animate together with up to five people.
          </p>

          <div className="room-lobby__notice">
            Rooms use the configured Wick WebSocket relay. The person who creates a server must keep their editor open while everyone animates.
          </div>

          <form onSubmit={this.enterRoom(joinRoom)}>
            <label htmlFor="server-name">Server name</label>
            <input
              id="server-name"
              type="text"
              value={this.state.serverName}
              onChange={this.updateField('serverName')}
              maxLength="48"
              autoComplete="off"
              required
              placeholder="e.g. Saturday animation"
            />
            <label htmlFor="server-password">Password</label>
            <input
              id="server-password"
              type="password"
              value={this.state.password}
              onChange={this.updateField('password')}
              maxLength="128"
              autoComplete="new-password"
              required
              placeholder="Enter the server password"
            />
            <label htmlFor="animator-name">Your name</label>
            <input
              id="animator-name"
              type="text"
              value={this.state.displayName}
              onChange={this.updateField('displayName')}
              maxLength="32"
              autoComplete="nickname"
              required
              placeholder="The name others will see"
            />
            <label htmlFor="animator-color">Cursor color</label>
            <input
              id="animator-color"
              className="room-lobby__color"
              type="color"
              value={this.state.color}
              onChange={this.updateField('color')}
              aria-label="Choose your cursor color"
            />

            {this.state.error &&
              <div className="room-lobby__error" role="alert">{this.state.error}</div>}

            <div className="room-lobby__actions">
              <button
                type="button"
                className="room-lobby__button room-lobby__button--secondary"
                disabled={disabled || !this.state.serverName || !this.state.password || !this.state.displayName.trim()}
                onClick={this.enterRoom(createRoom)}
              >
                Create server
              </button>
              <button
                type="submit"
                className="room-lobby__button"
                disabled={disabled || !this.state.serverName || !this.state.password || !this.state.displayName.trim()}
              >
                {this.state.loading ? 'Connecting…' : 'Join server'}
              </button>
            </div>
          </form>

          <button
            type="button"
            className="room-lobby__cancel"
            onClick={this.props.onCancel}
          >
            Back to editor
          </button>

          <p className="room-lobby__footnote">
            Server names and passwords are required. Only people with the password
            can join, and each server holds up to five animators.
          </p>
        </section>
      </main>
    );
  }
}

export default RoomLobby;
