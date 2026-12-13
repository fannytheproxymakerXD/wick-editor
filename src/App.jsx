import React, { Component } from 'react';
import Editor from './Editor/Editor';
import RoomLobby from './RoomLobby';

class App extends Component {
  state = { room: null, showRoomLobby: false };

  render() {
    return (
      <React.Fragment>
        <Editor
          collaborationRoom={this.state.room}
          onOpenRoomLobby={() => this.setState({ showRoomLobby: true })}
          onLeaveRoom={() => this.setState({ room: null })}
        />
        {this.state.showRoomLobby &&
          <RoomLobby
            onEnterRoom={room => this.setState({ room, showRoomLobby: false })}
            onCancel={() => this.setState({ showRoomLobby: false })}
          />}
      </React.Fragment>
    );
  }
}

export default App;
